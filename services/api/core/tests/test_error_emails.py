"""Crashes are emailed to ADMINS (core/settings.py, Error emails); handled errors and repeats are not
(core.logs.CrashesOnly)."""

import logging
import sys
import threading
import time
from unittest import mock

from django.core import mail
from django.test import SimpleTestCase, TestCase, override_settings

from core.logs import BackgroundAdminEmailHandler, CrashesOnly, scrub

ADMINS = [("ops@example.com", "ops@example.com")]


def record(exception=None, status_code=None):
    exc_info = None
    if exception is not None:
        try:
            raise exception
        except Exception:
            exc_info = sys.exc_info()
    entry = logging.LogRecord("some.logger", logging.ERROR, __file__, 1, "message", None, exc_info)
    if status_code is not None:
        entry.status_code = status_code
    return entry


class CrashesOnlyTests(SimpleTestCase):
    def test_only_records_with_an_exception(self):
        self.assertFalse(CrashesOnly().filter(record()))
        self.assertTrue(CrashesOnly().filter(record(KeyError("x"))))

    def test_not_a_4xx(self):
        self.assertFalse(CrashesOnly().filter(record(ValueError("bad host"), status_code=400)))
        self.assertTrue(CrashesOnly().filter(record(ValueError("x"), status_code=500)))

    def test_each_kind_once_every_10_minutes(self):
        crashes = CrashesOnly()
        with mock.patch("core.logs.time.monotonic", return_value=1000.0):
            self.assertTrue(crashes.filter(record(KeyError("a"))))
            self.assertFalse(crashes.filter(record(KeyError("b"))), "same kind: not again")
            self.assertTrue(crashes.filter(record(TypeError("c"))), "another kind")
        with mock.patch("core.logs.time.monotonic", return_value=1000.0 + CrashesOnly.QUIET_SECONDS):
            self.assertTrue(crashes.filter(record(KeyError("d"))), "10 minutes later")


class RequestCrashEmailed(Exception):
    """Its own type, so no earlier crash in the test run holds back its email."""


class AppCrashEmailed(Exception):
    pass


@override_settings(ADMINS=ADMINS)
class ErrorEmailTests(TestCase):
    def test_a_crashed_request_is_emailed(self):
        broken = mock.MagicMock()
        broken.cursor.side_effect = RequestCrashEmailed("boom")
        client = self.client_class(raise_request_exception=False)
        with mock.patch("core.views.connection", broken):
            self.assertEqual(client.get("/api/health").status_code, 500)
        BackgroundAdminEmailHandler.wait_until_sent()
        self.assertEqual(len(mail.outbox), 1)
        self.assertTrue(mail.outbox[0].subject.startswith("[Seventh Vote API] "))
        self.assertIn("RequestCrashEmailed", mail.outbox[0].body)

    def test_an_exception_logged_by_the_app_is_emailed_but_a_plain_error_is_not(self):
        logger = logging.getLogger("simulation.services")
        logger.error("a handled problem, no exception")
        BackgroundAdminEmailHandler.wait_until_sent()
        self.assertEqual(len(mail.outbox), 0)
        try:
            raise AppCrashEmailed("vote count failed")
        except AppCrashEmailed:
            logger.exception("the vote count failed")
        BackgroundAdminEmailHandler.wait_until_sent()
        self.assertEqual(len(mail.outbox), 1)

    @override_settings(ADMINS=[])
    def test_no_email_without_admins(self):
        try:
            raise AppCrashEmailed("x")
        except AppCrashEmailed:
            logging.getLogger("ai.embeddings").exception("embedding failed")
        BackgroundAdminEmailHandler.wait_until_sent()
        self.assertEqual(len(mail.outbox), 0)


class LeakCrash(Exception):
    pass


# Everything here is in the crashing request or its error; none of it may reach the email.
SECRETS = {
    "bearer token": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ2aWN0aW0ifQ.c2lnbmF0dXJlVmFsdWU",
    "cookie value": "CookieValueSecret12345",
    "query token": "QueryTokenSecret999",
    "other query value": "PrivateSearchTerm",
    "client IP": "203.0.113.77",
    "email address": "victim.person@example.org",
    "user agent": "VictimBrowser/1.0",
    "database password": "DbPassw0rdInMessage",
    "SerpAPI key": "SerpKeyValue123",
}


@override_settings(ADMINS=ADMINS, DEBUG=False)
class ErrorEmailLeakTests(TestCase):
    """Django's own error report carries the request's cookies, query, headers and IP, and every setting. The email
    is a cleaned summary instead (core.logs.crash_summary)."""

    @classmethod
    def setUpTestData(cls):
        broken = mock.MagicMock()
        broken.cursor.side_effect = LeakCrash(
            f"failed for {SECRETS['email address']} via postgresql://u:{SECRETS['database password']}@db/x and "
            f"https://serpapi.com/search?q=x&api_key={SECRETS['SerpAPI key']}"
        )
        client = cls.client_class(raise_request_exception=False)
        with mock.patch("core.views.connection", broken):
            cls.status = client.get(
                f"/api/health?token={SECRETS['query token']}&member={SECRETS['other query value']}",
                HTTP_AUTHORIZATION=f"Bearer {SECRETS['bearer token']}",
                HTTP_COOKIE=f"sv_access={SECRETS['cookie value']}",
                HTTP_X_FORWARDED_FOR=SECRETS["client IP"],
                HTTP_USER_AGENT=SECRETS["user agent"],
            ).status_code
        BackgroundAdminEmailHandler.wait_until_sent()
        cls.emails = list(mail.outbox)

    def email_text(self):
        message = self.emails[0]
        return "\n".join([message.subject, message.body, *(content for content, _ in message.alternatives)])

    def test_the_crash_is_emailed_once(self):
        self.assertEqual(self.status, 500)
        self.assertEqual(len(self.emails), 1)

    def test_none_of_the_request_or_error_secrets_reach_the_email(self):
        text = self.email_text()
        for what, secret in SECRETS.items():
            with self.subTest(what):
                self.assertNotIn(secret, text)

    def test_no_settings_headers_or_cookies_and_no_html_copy(self):
        text = self.email_text()
        for part in ("INSTALLED_APPS", "JWT_AUDIENCE", "HTTP_", "REMOTE_ADDR", "COOKIES", "QUERY_STRING", "sv_access"):
            with self.subTest(part):
                self.assertNotIn(part, text)
        self.assertEqual(self.emails[0].alternatives, [])

    def test_what_is_needed_to_find_the_bug_is_there(self):
        text = self.email_text()
        self.assertIn("Request: GET /api/health", text)
        self.assertIn("LeakCrash", text)
        self.assertIn("core/views.py", text)

    def test_an_app_log_message_is_cleaned_too(self):
        mail.outbox = []
        try:
            raise AppCrashEmailed("x")
        except AppCrashEmailed:
            logging.getLogger("crawler.fetch").exception("fetch failed for %s", SECRETS["email address"])
        BackgroundAdminEmailHandler.wait_until_sent()
        self.assertEqual(len(mail.outbox), 1)
        self.assertNotIn(SECRETS["email address"], mail.outbox[0].subject + mail.outbox[0].body)
        self.assertIn("fetch failed for [email]", mail.outbox[0].subject)


class ScrubTests(SimpleTestCase):
    def test_removes_what_identifies_a_person_or_opens_an_account(self):
        cases = {
            "an email address": ("Unique constraint for jane.doe+x@mail.example.com", "jane.doe+x@mail.example.com"),
            "database credentials": ("can't reach postgresql://admin:s3cr3t@db:5432/x", "s3cr3t"),
            "an API key in a URL": ("GET https://serpapi.com/search?engine=google&api_key=abc123", "abc123"),
            "a token parameter": ("GET /api/x?access_token=short1&q=y", "short1"),
            "a bearer token": ("Authorization: Bearer abc.def-ghi", "abc.def-ghi"),
            "a JWT": ("bad token eyJhbGciOi.eyJzdWIi.sig_value", "eyJhbGciOi.eyJzdWIi.sig_value"),
            "a long opaque token": ("hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "9f86d0"),
        }
        for what, (text, secret) in cases.items():
            with self.subTest(what):
                self.assertNotIn(secret, scrub(text))

    def test_keeps_a_traceback_readable(self):
        line = 'File "/app/simulation/voting.py", line 288, in goal_count\n    KeyError: \'Lean Support\''
        self.assertEqual(scrub(line), line)


@override_settings(ADMINS=ADMINS)
class ErrorEmailInBackgroundTests(SimpleTestCase):
    def test_logging_a_crash_does_not_wait_for_the_mail_server(self):
        released = threading.Event()
        sending = mock.patch("django.utils.log.AdminEmailHandler.send_mail", side_effect=lambda *a, **k: released.wait(5))
        with sending as send_mail:
            try:
                raise BackgroundCrash("x")
            except BackgroundCrash:
                started = time.monotonic()
                logging.getLogger("simulation.services").exception("member failed")
                self.assertLess(time.monotonic() - started, 1, "the log call returned before the email was sent")
            released.set()
            BackgroundAdminEmailHandler.wait_until_sent()
        send_mail.assert_called_once()


class BackgroundCrash(Exception):
    pass
