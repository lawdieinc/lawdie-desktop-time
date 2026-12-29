"""python3 -m unittest discover infra/problem-reports (needs boto3; sends nothing)."""

import base64
import hashlib
import json
import os
import unittest
from email import message_from_bytes as _parse
from email.policy import default as _policy
from unittest import mock

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("REPORT_TO", "to@example.com")
os.environ.setdefault("REPORT_FROM", "Reports <reports@example.com>")
KEY = "test-app-key"
os.environ["KEY_SHA256"] = hashlib.sha256(KEY.encode()).hexdigest()
os.environ.setdefault("AWS_ACCESS_KEY_ID", "test")
os.environ.setdefault("AWS_SECRET_ACCESS_KEY", "test")

import handler  # noqa: E402


def message_from_bytes(data):
    return _parse(data, policy=_policy)


PNG = handler.PNG_MAGIC + b"\x00" * 32
SNIP = handler.PNG_DATA_URL + base64.b64encode(PNG).decode()


def call(body, method="POST", key=KEY):
    event = {"requestContext": {"http": {"method": method}}, "body": json.dumps(body),
             "headers": {"x-lawdie-key": key} if key is not None else {}}
    with mock.patch.object(handler, "ses") as ses:
        result = handler.handler(event, None)
    sent = ses.send_email.call_args.kwargs if ses.send_email.called else None
    return result, sent


class Handler(unittest.TestCase):
    def setUp(self):
        handler._sent.clear()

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


if __name__ == "__main__":
    unittest.main()
