"""Time Capture's "Write to Clio": kept time entries become Clio time entries, and can be taken out again.

One Lambda behind a Function URL. The desktop app (src/main/clio.ts) posts JSON with the shared key in the
`x-lawdie-key` header. Three operations:

    write   {"op": "write", "marker"?: str, "entries": [{"key", "matter", "date", "hours", "rate", "note"}]}
            `matter` is the matter's number as Clio shows it (display number or custom number). Every matter is
            found before anything is written: if one entry cannot be written, none is. Answers, per entry, the
            new Clio id and the values read back from Clio after the write.
    undo    {"op": "undo", "marker"?: str, "ids": [int]}
            Deletes exactly these time entries, and only those that carry the marker (so only ones a write here
            made). Answers, per id, that it is gone, or why it was left.
    state   {"op": "state", "marker"?: str}
            The time entries in Clio that carry the marker.

The mark: the last line of every note written is "<marker>:time:<key>" (the key is the app's own entry id), the way
the other demos mark their Clio tasks and notes. Clio keeps no free field on a time entry (a `reference` sent with
one is dropped; tried 2026-12-09). Nothing without the mark is ever deleted.

Clio sign-in: the OAuth client is in Secrets Manager `lawdie-demos/clio-env`, the tokens in
`lawdie-demos/clio-tokens`, shared with every other Clio demo. The discipline is the one in the demos' clio_api.py:
read the tokens, refresh only when the access token has expired (or Clio answers 401), keep the refresh token
when Clio sends none back, stamp `saved_at`, and write the whole document back. Nothing here logs a secret.

Clio allows 50 calls a minute. A write of n entries on m matters costs m + n + 1 calls, an undo of n costs n + 2.
A 429 waits as long as Clio says and goes on.
"""
import base64
import hashlib
import hmac
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://app.clio.com"
API = BASE + "/api/v4"
ENV_SECRET = os.environ.get("CLIO_ENV_SECRET", "lawdie-demos/clio-env")
TOKENS_SECRET = os.environ.get("CLIO_TOKENS_SECRET", "lawdie-demos/clio-tokens")
KEY_SHA256 = os.environ.get("KEY_SHA256", "")
DEFAULT_MARKER = os.environ.get("MARKER", "lawdie-time-capture")
MARKER = re.compile(r"^[a-z0-9][a-z0-9-]{2,39}$")
DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_ENTRIES = 40
ACTIVITY_FIELDS = "id,type,date,quantity,quantity_in_hours,price,total,note,matter{id,display_number,description}"
MATTER_FIELDS = "id,display_number,custom_number,description,status,client{id,name}"

_sm = None
_tokens = None


class Problem(Exception):
    """Something the person can read. `status` is the HTTP status the app gets."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


# ------------------------------------------------------------------ sign-in
def _secrets():
    global _sm
    if _sm is None:
        import boto3
        _sm = boto3.client("secretsmanager")
    return _sm


def _load_env():
    env = {}
    for line in _secrets().get_secret_value(SecretId=ENV_SECRET)["SecretString"].splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return env


def _load_tokens():
    return json.loads(_secrets().get_secret_value(SecretId=TOKENS_SECRET)["SecretString"])


def _save_tokens(tok):
    tok["saved_at"] = int(time.time())
    _secrets().put_secret_value(SecretId=TOKENS_SECRET, SecretString=json.dumps(tok))


def _refresh(tok):
    env = _load_env()
    body = urllib.parse.urlencode({"grant_type": "refresh_token", "client_id": env["CLIO_CLIENT_ID"],
                                   "client_secret": env["CLIO_CLIENT_SECRET"], "refresh_token": tok["refresh_token"]}).encode()
    request = urllib.request.Request(BASE + "/oauth/token", data=body, method="POST", headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            new = json.loads(response.read())
    except urllib.error.HTTPError as error:
        raise Problem(f"Clio did not renew the sign-in (HTTP {error.code}). Nothing was written.", 502) from None
    if "refresh_token" not in new:
        new["refresh_token"] = tok["refresh_token"]
    _save_tokens(new)
    return new


def _expired(tok):
    return time.time() > tok.get("saved_at", 0) + tok.get("expires_in", 0) - 120


def _access(renew=False):
    """The access token. Read from the secret once an invocation; refreshed only when it has expired. `renew` is
    for a 401: another demo may have refreshed since we read, so the secret is read again before we refresh."""
    global _tokens
    if _tokens is None:
        _tokens = _load_tokens()
    if renew:
        latest = _load_tokens()
        _tokens = latest if latest.get("access_token") != _tokens.get("access_token") and not _expired(latest) else _refresh(latest)
    elif _expired(_tokens):
        _tokens = _refresh(_tokens)
    return _tokens["access_token"]


# ------------------------------------------------------------------ Clio
def _send(method, path, params=None, payload=None, deadline=None):
    """One Clio call: (status, parsed body or None). Waits out a 429 as Clio asks. A read or a delete is sent again
    after a 5xx; a create is not, so a time entry is never made twice."""
    url = API + path + ("?" + urllib.parse.urlencode(params, doseq=True) if params else "")
    data = json.dumps({"data": payload}).encode() if payload is not None else None
    renewed = False
    for attempt in range(6):
        headers = {"Authorization": "Bearer " + _access(), "Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=25 if method == "GET" else 60) as response:
                raw = response.read()
                return response.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as error:
            status, raw = error.code, error.read()
            if status == 401 and not renewed:
                renewed = True
                _access(renew=True)
                continue
            if status == 429 or (500 <= status < 600 and method != "POST"):
                wait = min(float(error.headers.get("Retry-After") or 0) or 1.5 * (attempt + 1), 30.0)
                if deadline is not None and time.time() + wait > deadline:
                    raise Problem("Clio is busy. Wait a minute and try again.", 503) from None
                time.sleep(wait)
                continue
            try:
                body = json.loads(raw) if raw else None
            except ValueError:
                body = None
            return status, body
        except (urllib.error.URLError, TimeoutError):
            if method == "POST" or attempt >= 2:
                raise Problem("Clio did not answer. Check Clio before trying again.", 504) from None
            time.sleep(2)
    raise Problem("Clio is busy. Wait a minute and try again.", 503)


def _clio_message(status, body):
    error = (body or {}).get("error") if isinstance(body, dict) else None
    message = (error or {}).get("message") if isinstance(error, dict) else None
    return f"Clio refused it: {str(message)[:200]}" if message else f"Clio answered HTTP {status}."


def _find_matter(number, deadline):
    """The one open-or-not matter with this number, or a Problem naming why not."""
    status, body = _send("GET", "/matters", {"query": number, "fields": MATTER_FIELDS, "limit": 50}, deadline=deadline)
    if status != 200:
        raise Problem(_clio_message(status, body), 502)
    hits = [m for m in body.get("data", []) if number in (m.get("display_number"), m.get("custom_number"))]
    if not hits:
        raise Problem(f"Clio has no matter numbered {number}.", 404)
    if len(hits) > 1:
        raise Problem(f"Clio has {len(hits)} matters numbered {number}.", 409)
    return hits[0]


def _by_ids(ids, deadline):
    """The activities among `ids` that exist, by id. One call per 50."""
    found = {}
    for start in range(0, len(ids), 50):
        chunk = ids[start:start + 50]
        status, body = _send("GET", "/activities", {"ids[]": chunk, "fields": ACTIVITY_FIELDS, "limit": 200}, deadline=deadline)
        if status != 200:
            raise Problem(_clio_message(status, body), 502)
        for row in body.get("data", []):
            if row.get("id") in chunk:
                found[row["id"]] = row
    return found


def _stored(row, matter=None):
    """What Clio holds for one time entry, in the app's words."""
    m = row.get("matter") or {}
    hours = row.get("quantity_in_hours")
    if hours is None and row.get("quantity") is not None:
        hours = row["quantity"] / 3600
    note, mark = _split(row.get("note"))
    return {
        "id": row.get("id"),
        "matter": m.get("display_number"),
        "matter_id": m.get("id"),
        "matter_description": m.get("description"),
        "client": ((matter or {}).get("client") or {}).get("name"),
        "date": row.get("date"),
        "hours": round(float(hours), 4) if hours is not None else None,
        "rate": row.get("price"),
        "total": row.get("total"),
        "note": note,
        "mark": mark,
    }


def _mark(marker, key):
    return f"{marker}:time:{key}"


def _split(note):
    """(the narrative, the mark line or None): the mark is the note's last line."""
    lines = str(note or "").rstrip().splitlines()
    if lines and re.match(r"^[a-z0-9][a-z0-9-]{2,39}:time:\S+$", lines[-1].strip()):
        return "\n".join(lines[:-1]).rstrip(), lines[-1].strip()
    return str(note or ""), None


def _marked(row, marker):
    mark = _split(row.get("note"))[1]
    return bool(mark) and mark.startswith(marker + ":time:")


# ------------------------------------------------------------------ operations
def _clean_entries(raw):
    if not isinstance(raw, list) or not raw:
        raise Problem("No entries were sent.")
    if len(raw) > MAX_ENTRIES:
        raise Problem(f"At most {MAX_ENTRIES} entries can be written at once.")
    out, seen = [], set()
    for e in raw:
        if not isinstance(e, dict):
            raise Problem("An entry was not readable.")
        key, matter, date, note = (str(e.get(k) or "").strip() for k in ("key", "matter", "date", "note"))
        hours, rate = e.get("hours"), e.get("rate")
        if not key or not re.match(r"^[A-Za-z0-9._-]{1,80}$", key) or key in seen:
            raise Problem("Each entry needs its own key.")
        if not matter or len(matter) > 60:
            raise Problem("An entry has no matter number.")
        if not DAY.match(date):
            raise Problem("An entry has no date.")
        if isinstance(hours, bool) or not isinstance(hours, (int, float)) or not 0 < hours <= 24:
            raise Problem("An entry's hours must be more than 0 and at most 24.")
        if isinstance(rate, bool) or not isinstance(rate, (int, float)) or not 0 <= rate <= 100000:
            raise Problem("An entry's rate is not a number.")
        if not note or len(note) > 5000:
            raise Problem("An entry has no narrative.")
        seen.add(key)
        out.append({"key": key, "matter": matter, "date": date, "hours": float(hours), "rate": float(rate), "note": note})
    return out


def write(body, marker, deadline):
    entries = _clean_entries(body.get("entries"))
    # Every matter first: one entry that cannot be written stops them all, before Clio is changed.
    matters, problems = {}, {}
    for number in dict.fromkeys(e["matter"] for e in entries):
        try:
            matters[number] = _find_matter(number, deadline)
        except Problem as problem:
            if problem.status >= 500:
                raise
            problems[number] = str(problem)
    if problems:
        return {"ok": False, "written": 0,
                "results": [{"key": e["key"], "ok": False, "problem": problems.get(e["matter"], "Not written, because another entry could not be.")} for e in entries]}
    results, created = [], {}
    for e in entries:
        m = matters[e["matter"]]
        payload = {"type": "TimeEntry", "date": e["date"], "quantity": int(round(e["hours"] * 3600)), "price": e["rate"],
                   "note": e["note"].rstrip() + "\n" + _mark(marker, e["key"]), "matter": {"id": m["id"]}}
        try:
            status, answer = _send("POST", "/activities", {"fields": ACTIVITY_FIELDS}, payload, deadline)
        except Problem as problem:
            results.append({"key": e["key"], "ok": False, "problem": str(problem)})
            continue
        if status not in (200, 201) or not (answer or {}).get("data", {}).get("id"):
            results.append({"key": e["key"], "ok": False, "problem": _clio_message(status, answer)})
            continue
        created[answer["data"]["id"]] = (e, m, answer["data"])
        results.append({"key": e["key"], "ok": True, "id": answer["data"]["id"]})
    # Read back what Clio now holds, in one call; fall back to what the create answered.
    try:
        held = _by_ids(list(created), deadline) if created else {}
    except Problem:
        held = {}
    for r in results:
        if r["ok"]:
            e, m, made = created[r["id"]]
            r["stored"] = _stored(held.get(r["id"], made), m)
            r["read_back"] = r["id"] in held
    written = sum(1 for r in results if r["ok"])
    return {"ok": written == len(entries), "written": written, "results": results}


def undo(body, marker, deadline):
    raw = body.get("ids")
    if not isinstance(raw, list) or not raw or len(raw) > MAX_ENTRIES or any(isinstance(i, bool) or not isinstance(i, int) or i <= 0 for i in raw):
        raise Problem("No Clio entries were named.")
    ids = list(dict.fromkeys(raw))
    held = _by_ids(ids, deadline)
    results = {}
    for i in ids:
        row = held.get(i)
        if row is None:
            results[i] = {"id": i, "gone": True, "removed": False, "note": "It was already gone from Clio."}
        elif row.get("type") != "TimeEntry" or not _marked(row, marker):
            results[i] = {"id": i, "gone": False, "removed": False, "problem": "Time Capture did not write this entry, so it was left alone."}
        else:
            status, answer = _send("DELETE", f"/activities/{i}", deadline=deadline)
            if status in (200, 204, 404):
                results[i] = {"id": i, "gone": True, "removed": status != 404}
            else:
                results[i] = {"id": i, "gone": False, "removed": False, "problem": _clio_message(status, answer)}
    # Confirm with Clio that each one is gone.
    claimed = [i for i in ids if results[i]["gone"]]
    still = _by_ids(claimed, deadline) if claimed else {}
    for i in claimed:
        if i in still:
            results[i] = {"id": i, "gone": False, "removed": False, "problem": "Clio still lists this entry."}
    gone = sum(1 for r in results.values() if r["gone"])
    return {"ok": gone == len(ids), "gone": gone, "results": [results[i] for i in ids]}


def state(body, marker, deadline):
    """Every time entry that carries the mark. Clio's search does not read notes, so the entries are paged, newest first."""
    rows, params, path = [], {"type": "TimeEntry", "fields": ACTIVITY_FIELDS, "limit": 200, "order": "id(desc)"}, "/activities"
    for _ in range(20):
        status, answer = _send("GET", path, params, deadline=deadline)
        if status != 200:
            raise Problem(_clio_message(status, answer), 502)
        rows += [r for r in answer.get("data", []) if _marked(r, marker)]
        following = ((answer.get("meta") or {}).get("paging") or {}).get("next")
        if not following:
            break
        if not following.startswith(API + "/"):
            raise Problem("Clio returned an unexpected next page.", 502)
        path, params = following[len(API):].split("?", 1)[0], dict(urllib.parse.parse_qsl(urllib.parse.urlparse(following).query))
    return {"ok": True, "marker": marker, "entries": [_stored(r) for r in rows]}


OPS = {"write": write, "undo": undo, "state": state}


# ------------------------------------------------------------------ the door
def _answer(status, payload):
    return {"statusCode": status, "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"}, "body": json.dumps(payload)}


def handler(event, context):
    global _tokens
    _tokens = None  # a warm start never trusts tokens read by an earlier press
    headers = {str(k).lower(): v for k, v in (event.get("headers") or {}).items()}
    given = hashlib.sha256(str(headers.get("x-lawdie-key") or "").encode()).hexdigest()
    if not KEY_SHA256 or not hmac.compare_digest(given, KEY_SHA256):
        return _answer(401, {"ok": False, "problem": "The key is missing or wrong."})
    if ((event.get("requestContext") or {}).get("http") or {}).get("method") != "POST":
        return _answer(405, {"ok": False, "problem": "Send a POST."})
    try:
        raw = event.get("body") or ""
        body = json.loads(base64.b64decode(raw) if event.get("isBase64Encoded") else raw)
        if not isinstance(body, dict) or body.get("op") not in OPS:
            raise Problem("Name an operation: write, undo or state.")
        marker = body.get("marker") or DEFAULT_MARKER
        if not isinstance(marker, str) or not MARKER.match(marker):
            raise Problem("The marker is not usable.")
        remaining = context.get_remaining_time_in_millis() / 1000 if context is not None else 110
        result = OPS[body["op"]](body, marker, time.time() + remaining - 8)
        print(json.dumps({"op": body["op"], "marker": marker, "ok": result.get("ok"), "count": len(result.get("results", result.get("entries", [])))}))
        return _answer(200, result)
    except Problem as problem:
        print(json.dumps({"level": "warn", "status": problem.status, "problem": str(problem)}))
        return _answer(problem.status, {"ok": False, "problem": str(problem)})
    except ValueError:
        return _answer(400, {"ok": False, "problem": "The request was not readable."})
    except Exception as error:  # never a stack with a request in it
        print(json.dumps({"level": "error", "error": type(error).__name__}))
        return _answer(500, {"ok": False, "problem": "The Clio writer failed. Nothing more was written."})
