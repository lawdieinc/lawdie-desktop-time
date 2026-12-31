"""python3 -m unittest discover infra/problem-reports (needs boto3; sends nothing)."""

import base64
import contextlib
import hashlib
import io
import json
import os
import unittest
import urllib.error
from email import message_from_bytes as _parse
from email.policy import default as _policy
from unittest import mock

from botocore.config import Config
from botocore.exceptions import ClientError

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("REPORT_TO", "to@example.com")
os.environ.setdefault("REPORT_FROM", "Reports <reports@example.com>")
KEY = "test-app-key"
os.environ["KEY_SHA256"] = hashlib.sha256(KEY.encode()).hexdigest()
os.environ.setdefault("AWS_ACCESS_KEY_ID", "test")
os.environ.setdefault("AWS_SECRET_ACCESS_KEY", "test")
# No Linear unless a test asks for it.
os.environ.pop("LINEAR_KEY_PARAMETER", None)
os.environ.pop("LINEAR_TEAM_KEY", None)

import handler  # noqa: E402


def message_from_bytes(data):
    return _parse(data, policy=_policy)


PNG = handler.PNG_MAGIC + b"\x00" * 32
SNIP = handler.PNG_DATA_URL + base64.b64encode(PNG).decode()
LINEAR_KEY = "lin_api_test_secret"
PRIVATE = "Harmon settlement figure 42,000"


def call(body, method="POST", key=KEY, ses_error=None, context=None):
    event = {"requestContext": {"http": {"method": method}}, "body": json.dumps(body),
             "headers": {"x-lawdie-key": key} if key is not None else {}}
    with mock.patch.object(handler, "ses") as ses:
        ses.send_email.side_effect = ses_error
        result = handler.handler(event, context)
    sent = ses.send_email.call_args.kwargs if ses.send_email.called else None
    return result, sent


def label(id, name, team="team-law", parent=None, group=False):
    return {"id": id, "name": name, "isGroup": group, "team": {"id": team} if team else None,
            "parent": {"name": parent} if parent else None}


# The right ones last, so taking the first by name would pick wrong.
LABELS = [
    label("report-other-team", "Problem report", team="team-other"),
    label("report-workspace", "Problem report", team=None),
    label("report-grouped", "Problem report", parent="Triage"),
    label("report", "Problem report"),
    label("app-group", "Desktop Time", group=True),
    label("app-loose", "Desktop Time"),
    label("app-other-group", "Desktop Time", parent="Platform"),
    label("app-other-team", "Desktop Time", team="team-other", parent="App"),
    label("app-workspace", "Desktop Time", team=None, parent="App"),
    label("app", "Desktop Time", parent="App"),
]


class Answer(io.BytesIO):
    status = 200


class FakeLinear:
    """Stands in for urlopen: answers the team-and-labels lookup and issueCreate, recording each request."""

    def __init__(self, labels=LABELS, fail=None, errors=None):
        self.labels, self.fail, self.errors, self.requests = labels, fail, errors, []

    def __call__(self, request, timeout=None):
        body = json.loads(request.data)
        self.requests.append({"url": request.full_url, "key": request.get_header("Authorization"),
                              "type": request.get_header("Content-type"), "timeout": timeout,
                              "query": body["query"], "variables": body["variables"]})
        if self.fail:
            raise self.fail
        if self.errors:
            answer = {"errors": self.errors}
        elif "issueCreate" in body["query"]:
            answer = {"data": {"issueCreate": {"success": True, "issue": {"id": "issue-1"}}}}
        else:
            answer = {"data": {"teams": {"nodes": [{"id": "team-law"}]}, "issueLabels": {"nodes": self.labels}}}
        return Answer(json.dumps(answer).encode())

    def lookups(self):
        return [r for r in self.requests if "issueCreate" not in r["query"]]

    def created(self):
        return [r["variables"]["input"] for r in self.requests if "issueCreate" in r["query"]]


def ssm_answering(value=LINEAR_KEY, error=None):
    ssm = mock.Mock()
    ssm.get_parameter.return_value = {"Parameter": {"Value": value}}
    ssm.get_parameter.side_effect = error
    return ssm


def ssm_error(code, message=""):
    return ClientError({"Error": {"Code": code, "Message": message}, "ResponseMetadata": {"HTTPStatusCode": 400}}, "GetParameter")


@contextlib.contextmanager
def linear_env(linear, ssm=None, parameter="/test/linear-key"):
    ssm = ssm or ssm_answering()
    with mock.patch.object(handler, "LINEAR_KEY_PARAMETER", parameter), mock.patch.object(handler, "ssm", ssm), \
            mock.patch.object(handler.urllib.request, "urlopen", linear):
        yield ssm


def reset():
    handler._sent.clear()
    handler._linear_key = handler._UNSET
    handler._linear_target.clear()


class Handler(unittest.TestCase):
    def setUp(self):
        reset()

    def test_refuses_a_report_without_the_app_key(self):
        report = {"category": "bug", "description": "no key"}
        for key in (None, "", "wrong"):
            result, sent = call(report, key=key)
            self.assertEqual(result["statusCode"], 401)
            self.assertIsNone(sent)

    def test_refuses_every_report_when_no_key_is_configured(self):
        with mock.patch.object(handler, "KEY_SHA256", ""):
            for key in (KEY, ""):
                result, sent = call({"category": "bug", "description": "x"}, key=key)
                self.assertEqual(result["statusCode"], 401)
                self.assertIsNone(sent)

    def test_stops_sending_past_the_hourly_limit(self):
        report = {"category": "bug", "description": "again"}
        with mock.patch.object(handler.time, "monotonic", return_value=1000.0):
            for _ in range(handler.HOURLY_MAX):
                self.assertEqual(call(report)[0]["statusCode"], 201)
            result, sent = call(report)
        self.assertEqual(result["statusCode"], 429)
        self.assertIsNone(sent)
        with mock.patch.object(handler.time, "monotonic", return_value=1000.0 + 3601):
            self.assertEqual(call(report)[0]["statusCode"], 201)

    def test_refused_reports_do_not_count_toward_the_limit(self):
        for _ in range(handler.HOURLY_MAX + 5):
            self.assertEqual(call({"category": "nope", "description": "x"})[0]["statusCode"], 400)
        self.assertEqual(call({"category": "bug", "description": "real"})[0]["statusCode"], 201)

    def test_sends_report_with_snip_to_fixed_recipient(self):
        result, sent = call({
            "category": "bug",
            "description": "The Keep button does nothing\nsecond line",
            "snip": SNIP,
            "context": {"version": "0.19.0", "platform": "darwin", "screen": "activity", "account": "pat@firm.com", "extra": "dropped"},
            "to": "someone@else.com",
        })
        self.assertEqual(result["statusCode"], 201)
        self.assertEqual(sent["Destination"], {"ToAddresses": ["to@example.com"]})
        mail = message_from_bytes(sent["Content"]["Raw"]["Data"])
        self.assertEqual(mail["Subject"], "Time Capture problem: Something broke: The Keep button does nothing")
        self.assertEqual(mail["Reply-To"], "pat@firm.com")
        parts = list(mail.walk())
        text = next(p for p in parts if p.get_content_type() == "text/plain").get_content()
        self.assertIn("second line", text)
        self.assertIn("Version: 0.19.0", text)
        self.assertNotIn("dropped", text)
        image = next(p for p in parts if p.get_content_type() == "image/png")
        self.assertEqual(image.get_payload(decode=True), PNG)

    def test_without_snip_or_account(self):
        result, sent = call({"category": "question", "description": "How do I merge matters?"})
        self.assertEqual(result["statusCode"], 201)
        mail = message_from_bytes(sent["Content"]["Raw"]["Data"])
        self.assertIsNone(mail["Reply-To"])
        self.assertFalse(any(p.get_content_type() == "image/png" for p in mail.walk()))

    def test_newlines_cannot_add_headers(self):
        result, sent = call({"category": "other", "description": "hi\r\nBcc: x@y.com", "context": {"account": "a@b.com\nBcc: x@y.com"}})
        self.assertEqual(result["statusCode"], 201)
        mail = message_from_bytes(sent["Content"]["Raw"]["Data"])
        self.assertIsNone(mail["Bcc"])
        self.assertIsNone(mail["Reply-To"])

    def test_rejects_bad_reports(self):
        for body in (
            {"category": "nope", "description": "x"},
            {"category": "bug", "description": "   "},
            {"category": "bug", "description": "x", "snip": "data:image/jpeg;base64,AAAA"},
            {"category": "bug", "description": "x", "snip": handler.PNG_DATA_URL + base64.b64encode(b"not a png").decode()},
            {"category": "bug", "description": "x", "snip": handler.PNG_DATA_URL + "!!!"},
        ):
            result, sent = call(body)
            self.assertEqual(result["statusCode"], 400, body)
            self.assertIsNone(sent)

    def test_post_only(self):
        result, sent = call({}, method="GET")
        self.assertEqual(result["statusCode"], 405)
        self.assertIsNone(sent)


class LinearTicket(unittest.TestCase):
    def setUp(self):
        reset()

    def test_emails_and_files_a_ticket(self):
        first = "The Keep button does nothing " + "a" * 100
        linear = FakeLinear()
        with linear_env(linear):
            result, sent = call({
                "category": "bug",
                "description": f"{first}\nsecond line, *as written*",
                "snip": SNIP,
                "context": {"version": "0.19.0", "platform": "darwin", "os": "macOS 15.2", "screen": "activity",
                            "account": "pat@firm.com"},
            })
        self.assertEqual(result["statusCode"], 201)
        mail = message_from_bytes(sent["Content"]["Raw"]["Data"])
        self.assertEqual(mail["Subject"], f"Time Capture problem: Something broke: {first[:70]}")

        lookup, create = linear.requests
        for request in (lookup, create):
            self.assertEqual(request["url"], "https://api.linear.app/graphql")
            self.assertEqual(request["key"], LINEAR_KEY)
            self.assertEqual(request["type"], "application/json")
            self.assertEqual(request["timeout"], 4)
        self.assertEqual(lookup["variables"], {"teamKey": "LAW", "names": ["Problem report", "Desktop Time"]})
        issue = create["variables"]["input"]
        self.assertEqual(issue["teamId"], "team-law")
        self.assertEqual(issue["title"], f"Time Capture problem: Something broke: {first[:80]}")
        self.assertEqual(issue["labelIds"], ["report", "app"])
        body = issue["description"]
        self.assertTrue(body.startswith(f"Category: bug\n\n{first}\nsecond line, *as written*\n\n"))
        for fact in ("Version: 0.19.0", "Platform: darwin", "OS: macOS 15.2", "Screen: activity"):
            self.assertIn(fact, body)
        self.assertIn("A picture was sent with the report in the email", body)
        self.assertTrue(body.endswith("## Reporter\n\npat@firm.com"))
        self.assertEqual(body.count("pat@firm.com"), 1)

    def test_a_ticket_without_snip_or_account(self):
        linear = FakeLinear()
        with linear_env(linear):
            result, _ = call({"category": "question", "description": "How do I merge matters?", "context": {"version": "0.19.0"}})
        self.assertEqual(result["statusCode"], 201)
        (issue,) = linear.created()
        self.assertEqual(issue["title"], "Time Capture problem: Question: How do I merge matters?")
        self.assertTrue(issue["description"].startswith("Category: question\n\nHow do I merge matters?"))
        self.assertIn("Version: 0.19.0", issue["description"])
        self.assertNotIn("Platform", issue["description"])
        self.assertNotIn("picture", issue["description"])
        self.assertNotIn("Reporter", issue["description"])

    def test_a_warm_container_reads_the_key_and_looks_up_labels_once(self):
        linear = FakeLinear()
        with linear_env(linear) as ssm:
            for _ in range(2):
                self.assertEqual(call({"category": "bug", "description": "again"})[0]["statusCode"], 201)
        self.assertEqual(ssm.get_parameter.call_count, 1)
        ssm.get_parameter.assert_called_with(Name="/test/linear-key", WithDecryption=True)
        self.assertEqual(len(linear.lookups()), 1)
        self.assertEqual(len(linear.created()), 2)

    def test_files_with_the_labels_that_exist_and_logs_the_missing(self):
        cases = (
            ([], None, ["Problem report", "App / Desktop Time"]),
            ([label("app", "Desktop Time", parent="App")], ["app"], ["Problem report"]),
            ([label("report", "Problem report"), label("app-loose", "Desktop Time")], ["report"], ["App / Desktop Time"]),
            ([label("report-ws", "Problem report", team=None), label("app-ws", "Desktop Time", team=None, parent="App")],
             ["report-ws", "app-ws"], []),
        )
        for labels, ids, missing in cases:
            with self.subTest(labels=labels):
                reset()
                linear = FakeLinear(labels=labels)
                watch = self.assertLogs(handler.logger, "WARNING") if missing else self.assertNoLogs(handler.logger)
                with linear_env(linear), watch as logs:
                    self.assertEqual(call({"category": "bug", "description": PRIVATE})[0]["statusCode"], 201)
                (issue,) = linear.created()
                self.assertEqual(issue.get("labelIds"), ids)
                if missing:  # the exact lines, so neither the key nor the report is in them
                    self.assertEqual(logs.output, [f"WARNING:handler:Linear label not found: {m}" for m in missing])

    def test_labels_are_looked_up_again_until_every_one_is_found(self):
        linear = FakeLinear(labels=[label("report", "Problem report")])
        with linear_env(linear):
            with self.assertLogs(handler.logger, "WARNING") as logs:
                call({"category": "bug", "description": "first"})
            self.assertEqual(logs.output, ["WARNING:handler:Linear label not found: App / Desktop Time"])
            linear.labels = [label("report", "Problem report"), label("app", "Desktop Time", parent="App")]
            with self.assertNoLogs(handler.logger):
                call({"category": "bug", "description": "second"})
                call({"category": "bug", "description": "third"})
        self.assertEqual([i.get("labelIds") for i in linear.created()], [["report"], ["report", "app"], ["report", "app"]])
        self.assertEqual(len(linear.lookups()), 2)

    def test_timeouts_are_short(self):
        self.assertEqual(handler.LINEAR_TIMEOUT, 4)
        expected = handler.boto3.client(
            "ssm", config=Config(connect_timeout=2, read_timeout=3, retries={"max_attempts": 1})
        )._client_config
        client = handler.ssm._client_config
        self.assertEqual((client.connect_timeout, client.read_timeout, client.retries), (2, 3, expected.retries))

    def test_little_time_left_skips_the_ticket(self):
        for remaining, filed in ((8999, False), (9000, True)):
            with self.subTest(remaining=remaining):
                reset()
                linear = FakeLinear()
                context = mock.Mock(get_remaining_time_in_millis=mock.Mock(return_value=remaining))
                watch = self.assertNoLogs(handler.logger) if filed else self.assertLogs(handler.logger, "WARNING")
                with linear_env(linear) as ssm, watch as logs:
                    result, sent = call({"category": "bug", "description": PRIVATE}, context=context)
                self.assertEqual(result["statusCode"], 201)
                self.assertIsNotNone(sent)
                self.assertEqual(len(linear.created()), 1 if filed else 0)
                if not filed:
                    self.assertEqual(logs.output, ["WARNING:handler:Linear ticket skipped: 8999 ms remaining"])
                    for line in logs.output:
                        self.assertNotIn(LINEAR_KEY, line)
                        self.assertNotIn(PRIVATE, line)
                    ssm.get_parameter.assert_not_called()
                    self.assertEqual(linear.requests, [])

    def test_not_configured_with_little_time_left_logs_nothing(self):
        linear = FakeLinear()
        context = mock.Mock(get_remaining_time_in_millis=mock.Mock(return_value=5000))
        with linear_env(linear, parameter="") as ssm, self.assertNoLogs(handler.logger):
            self.assertEqual(call({"category": "bug", "description": "x"}, context=context)[0]["statusCode"], 201)
        ssm.get_parameter.assert_not_called()
        context.get_remaining_time_in_millis.assert_not_called()
        self.assertEqual(linear.requests, [])

    def test_a_failure_still_answers_201_and_logs_only_class_and_status(self):
        secret = f"{LINEAR_KEY} {PRIVATE}"
        cases = (
            ("HTTPError (status=401)", FakeLinear(fail=urllib.error.HTTPError(handler.LINEAR_URL, 401, secret, {}, None)), None),
            ("URLError (status=None)", FakeLinear(fail=urllib.error.URLError(secret)), None),
            ("LinearError (status=200)", FakeLinear(errors=[{"message": secret}]), None),
            ("ClientError (status=400)", FakeLinear(), ssm_answering(error=ssm_error("AccessDeniedException", secret))),
        )
        for line, linear, ssm in cases:
            with self.subTest(line):
                reset()
                with linear_env(linear, ssm), self.assertLogs(handler.logger, "WARNING") as logs:
                    result, sent = call({"category": "bug", "description": PRIVATE})
                self.assertEqual(result["statusCode"], 201)
                self.assertIsNotNone(sent)
                # The exact line: the key and the report, both in the error, are not in it.
                self.assertEqual(logs.output, [f"WARNING:handler:Linear ticket failed: {line}"])
                self.assertEqual(linear.created(), [])

    def test_a_failure_is_not_remembered(self):
        linear = FakeLinear(fail=urllib.error.URLError("timed out"))
        ssm = ssm_answering(error=ssm_error("ThrottlingException"))
        with linear_env(linear, ssm), self.assertLogs(handler.logger, "WARNING"):
            call({"category": "bug", "description": "first"})
            ssm.get_parameter.side_effect = None
            call({"category": "bug", "description": "second"})
            linear.fail = None
            call({"category": "bug", "description": "third"})
        self.assertEqual(ssm.get_parameter.call_count, 2)
        self.assertEqual(len(linear.lookups()), 2)
        self.assertEqual([i["title"] for i in linear.created()], ["Time Capture problem: Something broke: third"])

    def test_not_configured_files_nothing(self):
        for parameter, ssm in (("", ssm_answering()), ("/test/linear-key", ssm_answering(error=ssm_error("ParameterNotFound"))),
                               ("/test/linear-key", ssm_answering("  \n"))):
            with self.subTest(parameter=parameter, ssm=ssm.get_parameter.side_effect):
                reset()
                linear = FakeLinear()
                with linear_env(linear, ssm, parameter), self.assertNoLogs(handler.logger):
                    for _ in range(2):
                        result, sent = call({"category": "bug", "description": "x"})
                        self.assertEqual(result["statusCode"], 201)
                        self.assertIsNotNone(sent)
                self.assertEqual(linear.requests, [])
                self.assertEqual(ssm.get_parameter.call_count, 1 if parameter else 0)

    def test_a_report_that_is_not_sent_files_nothing(self):
        report = {"category": "bug", "description": "x"}
        linear = FakeLinear()
        with linear_env(linear) as ssm:
            self.assertEqual(call(report, key="wrong")[0]["statusCode"], 401)
            self.assertEqual(call({"category": "nope", "description": "x"})[0]["statusCode"], 400)
            with self.assertRaises(RuntimeError):
                call(report, ses_error=RuntimeError("SES down"))
            with mock.patch.object(handler, "HOURLY_MAX", len(handler._sent)):
                self.assertEqual(call(report)[0]["statusCode"], 429)
        ssm.get_parameter.assert_not_called()
        self.assertEqual(linear.requests, [])


if __name__ == "__main__":
    unittest.main()
