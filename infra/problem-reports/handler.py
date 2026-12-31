"""Report a problem, from Lawdie Time Capture: one report in, one email and one Linear ticket out.

The desktop app's main process POSTs JSON to this function's URL, with the app key in x-lawdie-key:

    {"category": "bug", "description": "...", "snip": "data:image/png;base64,..." (optional),
     "context": {"version": "0.19.0", "platform": "darwin", "os": "...", "screen": "activity",
                 "account": "person@firm.com" (optional)}}

and the report is emailed to REPORT_TO (the recipient is fixed here, never taken from the
request), with the snip attached and Reply-To set to the account when there is one.

Once the email is sent, the report is also filed as a Linear ticket, best effort: the API key is read
from Parameter Store (LINEAR_KEY_PARAMETER; unset or missing, no ticket), the picture stays in the
email, and a failure is logged by its class and status only, never the key or the report.
"""

import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import re
import time
import urllib.request
from email.message import EmailMessage

import boto3
from botocore.config import Config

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

LINEAR_URL = "https://api.linear.app/graphql"
LINEAR_TIMEOUT = 4
# Parameter Store answers fast or not at all; one try, so the ticket never holds the function long.
SSM_CONFIG = Config(connect_timeout=2, read_timeout=3, retries={"total_max_attempts": 1})
# Under this much time left (Parameter Store and two Linear calls at most), the ticket is skipped.
LINEAR_MIN_REMAINING_MS = 9000
# Parameter Store name of the Linear API key (a SecureString); unset, no ticket is filed.
LINEAR_KEY_PARAMETER = os.environ.get("LINEAR_KEY_PARAMETER", "")
LINEAR_TEAM_KEY = os.environ.get("LINEAR_TEAM_KEY", "LAW") or "LAW"
LINEAR_LABEL_REPORT = "Problem report"
LINEAR_LABEL_APP = "Desktop Time"
LINEAR_LABEL_APP_GROUP = "App"
# What a ticket shows of the context; the account goes under Reporter, on its own.
FACT_LABELS = (("version", "Version"), ("platform", "Platform"), ("os", "OS"), ("screen", "Screen"))
LINEAR_TARGET_QUERY = """query($teamKey: String!, $names: [String!]!) {
  teams(filter: { key: { eq: $teamKey } }) { nodes { id } }
  issueLabels(filter: { name: { in: $names } }, first: 100) { nodes { id name isGroup parent { name } team { id } } }
}"""
LINEAR_CREATE = "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id } } }"

ses = boto3.client("sesv2")
ssm = boto3.client("ssm", config=SSM_CONFIG)
logger = logging.getLogger(__name__)

# Kept for the life of the container: the key (None when not configured) and team key -> (team id, label ids),
# the latter only once every label was found.
_UNSET = object()
_linear_key = _UNSET
_linear_target = {}


class LinearError(Exception):
    """Linear refused a request. Carries the HTTP status only, never what Linear answered."""

    def __init__(self, status):
        super().__init__()
        self.status = status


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


def linear_key():
    """The Linear API key, or None when none is configured. A failure to read it is not remembered."""
    global _linear_key
    if not LINEAR_KEY_PARAMETER:
        return None
    if _linear_key is _UNSET:
        try:
            value = ssm.get_parameter(Name=LINEAR_KEY_PARAMETER, WithDecryption=True)["Parameter"]["Value"]
        except Exception as err:
            if ((getattr(err, "response", None) or {}).get("Error") or {}).get("Code") != "ParameterNotFound":
                raise
            value = ""
        _linear_key = value.strip() or None
    return _linear_key


def linear(key, query, variables):
    request = urllib.request.Request(
        LINEAR_URL,
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={"Content-Type": "application/json", "Authorization": key},
    )
    with urllib.request.urlopen(request, timeout=LINEAR_TIMEOUT) as resp:
        status, answer = resp.status, json.load(resp)
    if not isinstance(answer, dict) or answer.get("errors") or not isinstance(answer.get("data"), dict):
        raise LinearError(status)
    return answer["data"]


def linear_target(key):
    """The team's id and the ids of the labels found, looked up by name; labels are never made. Kept for the
    container once every label is found; with one missing, the next report looks them up again."""
    if LINEAR_TEAM_KEY not in _linear_target:
        data = linear(key, LINEAR_TARGET_QUERY, {"teamKey": LINEAR_TEAM_KEY, "names": [LINEAR_LABEL_REPORT, LINEAR_LABEL_APP]})
        teams = (data.get("teams") or {}).get("nodes") or []
        if not teams:
            raise LinearError(200)
        team_id = teams[0]["id"]
        labels = [
            n for n in (data.get("issueLabels") or {}).get("nodes") or []
            if not n.get("isGroup") and (n.get("team") is None or n["team"].get("id") == team_id)
        ]
        # An ungrouped Problem report first, and the team's own label before the workspace's.
        report = min(
            (n for n in labels if n.get("name") == LINEAR_LABEL_REPORT),
            key=lambda n: (n.get("parent") is not None, n.get("team") is None), default=None,
        )
        app = min(
            (n for n in labels if n.get("name") == LINEAR_LABEL_APP and (n.get("parent") or {}).get("name") == LINEAR_LABEL_APP_GROUP),
            key=lambda n: n.get("team") is None, default=None,
        )
        label_ids = []
        for name, label in ((LINEAR_LABEL_REPORT, report), (f"{LINEAR_LABEL_APP_GROUP} / {LINEAR_LABEL_APP}", app)):
            if label:
                label_ids.append(label["id"])
            else:
                logger.warning("Linear label not found: %s", name)
        if not (report and app):
            return team_id, label_ids
        _linear_target[LINEAR_TEAM_KEY] = (team_id, label_ids)
    return _linear_target[LINEAR_TEAM_KEY]


def build_ticket(report):
    """The ticket's title and Markdown description."""
    context = report["context"]
    first_line = one_line(report["description"].splitlines()[0], 80)
    title = f"Time Capture problem: {CATEGORIES[report['category']]}: {first_line}"
    details = [f"- {label}: {context[key]}" for key, label in FACT_LABELS if key in context]
    if report["snip"]:
        details.append("- A picture was sent with the report in the email; it is not attached to this ticket.")
    sections = [f"Category: {report['category']}", report["description"]]
    if details:
        sections.append("## Details\n\n" + "\n".join(details))
    if "account" in context:
        sections.append(f"## Reporter\n\n{context['account']}")
    return title, "\n\n".join(sections)


def file_linear_ticket(report, context=None):
    if not LINEAR_KEY_PARAMETER or _linear_key is None:
        return
    remaining = getattr(context, "get_remaining_time_in_millis", None)
    if callable(remaining):
        remaining_ms = remaining()
        if remaining_ms < LINEAR_MIN_REMAINING_MS:
            logger.warning("Linear ticket skipped: %d ms remaining", remaining_ms)
            return
    key = linear_key()
    if not key:
        return
    team_id, label_ids = linear_target(key)
    title, description = build_ticket(report)
    issue = {"teamId": team_id, "title": title, "description": description}
    if label_ids:
        issue["labelIds"] = label_ids
    data = linear(key, LINEAR_CREATE, {"input": issue})
    if not (data.get("issueCreate") or {}).get("success"):
        raise LinearError(200)


def handler(event, context):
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
    try:
        file_linear_ticket(report, context)
    except Exception as err:  # the email went; the ticket is a convenience
        response = getattr(err, "response", None)
        meta = (response.get("ResponseMetadata") or {}) if isinstance(response, dict) else {}
        status = getattr(err, "code", None) or getattr(err, "status", None) or meta.get("HTTPStatusCode")
        logger.warning("Linear ticket failed: %s (status=%s)", type(err).__name__, status)
    return reply(201, {"ok": True})
