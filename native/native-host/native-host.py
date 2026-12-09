#!/usr/bin/env python3
# The Chrome Native Messaging host of the Lawdie browser extension (co.lawdie.timecapture.native), for Linux.
# Chrome starts it and speaks over stdin/stdout: each message is a 4-byte little-endian length and that many
# bytes of UTF-8 JSON. Nothing but replies is ever written to stdout. It only puts files in the inbox folder;
# the app (src/main/extensionInbox.ts) reads them. The same protocol is main.swift (macOS) and Program.cs
# (Windows): change all three. Standard library only.
import base64
import binascii
import json
import os
import re
import struct
import sys
import uuid

MAX_MESSAGE = 8_388_608
MAX_JPEG = 4_194_304
MAX_SEGMENT = 65_536
MAX_PURGE = 500
ID = re.compile(r"\A[A-Za-z0-9_-]{4,64}\Z")

# The app's data folder is under $XDG_CONFIG_HOME when that is set (Electron's userData), else ~/.config.
CONFIG_ROOT = os.environ.get("XDG_CONFIG_HOME", "").strip() or os.path.join(os.path.expanduser("~"), ".config")
INBOX = os.environ.get("LAWDIE_EXTENSION_INBOX") or os.path.join(
    CONFIG_ROOT, "Lawdie Time Capture", "extension-inbox")


def valid_id(value):
    return isinstance(value, str) and ID.match(value) is not None


def valid_taken_at(value):
    """A whole number of 13 digits (epoch milliseconds), never a boolean or a fraction."""
    if isinstance(value, bool):
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, int) and 1_000_000_000_000 <= value <= 9_999_999_999_999:
        return value
    return None


def read_exact(stream, count):
    """The bytes, b"" at a clean end of input, None when the input ended part way."""
    data = b""
    while len(data) < count:
        chunk = stream.read(count - len(data))
        if not chunk:
            break
        data += chunk
    if len(data) == count:
        return data
    return b"" if not data else None


def send(reply):
    data = json.dumps(reply, separators=(",", ":")).encode("utf-8")
    out = sys.stdout.buffer
    out.write(struct.pack("<I", len(data)))
    out.write(data)
    out.flush()


def fail(message):
    return {"ok": False, "error": message}


def write_atomically(data, name):
    """A temporary file in the inbox, then a rename: the app never sees half a file."""
    temp = None
    try:
        os.makedirs(INBOX, mode=0o700, exist_ok=True)
        temp = os.path.join(INBOX, ".tmp-" + uuid.uuid4().hex)
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(temp, os.path.join(INBOX, name))
        return True
    except OSError:
        if temp:
            try:
                os.unlink(temp)
            except OSError:
                pass
        return False


def remove(name):
    try:
        os.unlink(os.path.join(INBOX, name))
    except OSError:
        pass


def purge(message):
    try:
        names = os.listdir(INBOX)
    except OSError:
        names = []
    if message.get("all") is True:
        for name in names:
            if (name.startswith("seg-") and name.endswith(".json")) or (name.startswith("shot-") and name.endswith(".jpg")):
                remove(name)
        return {"ok": True}
    ids = message.get("segIds")
    if not isinstance(ids, list) or len(ids) > MAX_PURGE:
        return fail("purge needs all or up to %d segIds" % MAX_PURGE)
    if not all(valid_id(i) for i in ids):
        return fail("invalid segId")
    for i in ids:
        remove("seg-%s.json" % i)
        # Exactly this id: an id may itself contain "-".
        shot = re.compile(r"\Ashot-%s-[0-9]{13}\.jpg\Z" % re.escape(i))
        for name in names:
            if shot.match(name):
                remove(name)
    return {"ok": True}


def handle(message):
    kind = message.get("type")
    if kind == "ping":
        return {"ok": True, "v": 1}
    if kind == "shot":
        seg_id = message.get("segId")
        if not valid_id(seg_id):
            return fail("invalid segId")
        taken_at = valid_taken_at(message.get("takenAt"))
        if taken_at is None:
            return fail("invalid takenAt")
        text = message.get("jpegBase64")
        if not isinstance(text, str) or len(text) > (MAX_JPEG // 3 + 1) * 4:
            return fail("invalid jpegBase64")
        try:
            jpeg = base64.b64decode(text, validate=True)
        except (binascii.Error, ValueError):
            return fail("invalid jpegBase64")
        if len(jpeg) > MAX_JPEG:
            return fail("invalid jpegBase64")
        if jpeg[:3] != b"\xff\xd8\xff":
            return fail("not a JPEG")
        return {"ok": True} if write_atomically(jpeg, "shot-%s-%d.jpg" % (seg_id, taken_at)) else fail("could not write")
    if kind == "segment":
        segment = message.get("segment")
        if not isinstance(segment, dict) or not valid_id(segment.get("id")):
            return fail("invalid segment")
        raw = json.dumps(segment, separators=(",", ":")).encode("utf-8")
        if len(raw) > MAX_SEGMENT:
            return fail("segment too large")
        return {"ok": True} if write_atomically(raw, "seg-%s.json" % segment["id"]) else fail("could not write")
    if kind == "purge":
        return purge(message)
    return fail("unknown type")


def main():
    stdin = sys.stdin.buffer
    while True:
        header = read_exact(stdin, 4)
        if header is None:
            return 1
        if header == b"":
            return 0
        (length,) = struct.unpack("<I", header)
        if length == 0 or length > MAX_MESSAGE:
            return 1
        body = read_exact(stdin, length)
        if not body:
            return 1
        try:
            message = json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            send(fail("invalid JSON"))
            continue
        if not isinstance(message, dict):
            send(fail("invalid JSON"))
            continue
        send(handle(message))


if __name__ == "__main__":
    sys.exit(main())
