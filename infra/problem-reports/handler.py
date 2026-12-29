"""Report a problem, from Lawdie Time Capture: one report in, one email out.

The desktop app's main process POSTs JSON to this function's URL, with the app key in x-lawdie-key:

    {"category": "bug", "description": "...", "snip": "data:image/png;base64,..." (optional),
     "context": {"version": "0.19.0", "platform": "darwin", "os": "...", "screen": "activity",
                 "account": "person@firm.com" (optional)}}

and the report is emailed to REPORT_TO (the recipient is fixed here, never taken from the
request), with the snip attached and Reply-To set to the account when there is one.
"""

import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import time
from email.message import EmailMessage

import boto3

REPORT_TO = os.environ["REPORT_TO"]
REPORT_FROM = os.environ["REPORT_FROM"]
# sha256 of the key the app sends as x-lawdie-key (PROBLEM_REPORT_KEY in src/shared/problemReport.ts).
KEY_SHA256 = os.environ.get("KEY_SHA256", "")

CATEGORIES = {"bug": "Something broke", "feature": "Feature request", "question": "Question", "other": "Other"}
DESCRIPTION_MAX = 4000
SNIP_MAX_BYTES = 2_000_000
BODY_MAX_BYTES = 3_000_000
CONTEXT_KEYS = ("version", "platform", "os", "screen", "account")
EMAIL = re.compile(r"^[^@\s<>,;\"]+@[^@\s<>,;\"]+\.[A-Za-z]{2,}$")
PNG_DATA_URL = "data:image/png;base64,"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
# The URL is public (the app has no credentials), so sending is capped. The count lives in this
# container; deploy.sh allows two containers, and a flood keeps them warm, so it stops at about
# twice this an hour.
HOURLY_MAX = 20
_sent = []

ses = boto3.client("sesv2")


def reply(status, body):
    return {"statusCode": status, "headers": {"content-type": "application/json"}, "body": json.dumps(body)}


def one_line(text, limit):
    return re.sub(r"[\x00-\x1f\x7f]+", " ", text).strip()[:limit]


def parse(event):
    """The report, or an error message for a 400."""
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8", "replace")
    if len(raw) > BODY_MAX_BYTES:
        return None, "Report is too large"
    try:
        data = json.loads(raw)
    except ValueError:
        return None, "Body is not JSON"
    if not isinstance(data, dict):
        return None, "Body is not an object"

    category = data.get("category")
    if category not in CATEGORIES:
        return None, "Unknown category"
    description = data.get("description")
    if not isinstance(description, str) or not description.strip():
        return None, "Description is required"
    description = description.strip()[:DESCRIPTION_MAX]

    snip = None
    if data.get("snip") is not None:
        value = data["snip"]
        if not isinstance(value, str) or not value.startswith(PNG_DATA_URL):
            return None, "Snip must be a PNG data URL"
        try:
            snip = base64.b64decode(value[len(PNG_DATA_URL):], validate=True)
        except (binascii.Error, ValueError):
            return None, "Snip is not valid base64"
        if len(snip) > SNIP_MAX_BYTES or not snip.startswith(PNG_MAGIC):
            return None, "Snip is not a PNG under 2 MB"

    given = data.get("context") if isinstance(data.get("context"), dict) else {}
    context = {k: one_line(given[k], 300) for k in CONTEXT_KEYS if isinstance(given.get(k), str) and given[k].strip()}
    if "account" in context and not EMAIL.match(context["account"]):
        del context["account"]
    return {"category": category, "description": description, "snip": snip, "context": context}, None


def build_email(report):
    context = report["context"]
    first_line = one_line(report["description"].splitlines()[0], 70)
    message = EmailMessage()
    message["Subject"] = f"Time Capture problem: {CATEGORIES[report['category']]}: {first_line}"
    message["From"] = REPORT_FROM
    message["To"] = REPORT_TO
    if "account" in context:
        message["Reply-To"] = context["account"]
    details = "\n".join(f"{key.capitalize()}: {context[key]}" for key in CONTEXT_KEYS if key in context)
    picture = "A snip of the app is attached." if report["snip"] else "No snip attached."
    message.set_content(
        f"{CATEGORIES[report['category']]}\n\n{report['description']}\n\n---\n{details or 'No context sent.'}\n{picture}\n"
    )
    if report["snip"]:
        message.add_attachment(report["snip"], maintype="image", subtype="png", filename="snip.png")
    return message


def handler(event, _context):
    method = event.get("requestContext", {}).get("http", {}).get("method")
    if method != "POST":
        return reply(405, {"error": "POST only"})
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    given = hashlib.sha256(str(headers.get("x-lawdie-key") or "").encode()).hexdigest()
    if not KEY_SHA256 or not hmac.compare_digest(given, KEY_SHA256):
        return reply(401, {"error": "Update Time Capture to send a report"})
    report, error = parse(event)
    if error:
        return reply(400, {"error": error})
    now = time.monotonic()
    _sent[:] = [t for t in _sent if now - t < 3600]
    if len(_sent) >= HOURLY_MAX:
        return reply(429, {"error": "Too many reports right now. Try again in an hour."})
    _sent.append(now)
    message = build_email(report)
    ses.send_email(
        FromEmailAddress=REPORT_FROM,
        Destination={"ToAddresses": [REPORT_TO]},
        Content={"Raw": {"Data": message.as_bytes()}},
    )
    return reply(201, {"ok": True})
