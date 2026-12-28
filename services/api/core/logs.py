import logging
import re
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from django.conf import settings
from django.utils.log import AdminEmailHandler

MAX_TRACEBACK_LINES = 60

# What could identify a person or open an account, removed from free text (an error message, a traceback). The same
# rules as the auth service's crash emails (services/auth/src/infrastructure/logging/crash-reporter.ts).
SCRUBS = [
    # Credentials inside a URL, e.g. postgresql://user:password@host
    (re.compile(r"\b([a-z][a-z0-9+.-]*://)[^\s/@]+@", re.I), r"\1[redacted]@"),
    # Secrets passed as URL parameters, e.g. ?token=... or &api_key=... (SerpAPI's key travels in the URL)
    (
        re.compile(r"([?&#;][\w-]*(?:token|code|key|secret|pass|signature|auth)[\w-]*=)[^&\s#'\"]+", re.I),
        r"\1[redacted]",
    ),
    (re.compile(r"\bBearer\s+[^\s'\"]+", re.I), "Bearer [redacted]"),
    # JSON Web Tokens
    (re.compile(r"\beyJ[\w-]+\.[\w-]+\.[\w-]+"), "[token]"),
    (re.compile(r"\b[\w.%+-]+@[\w-]+(?:\.[\w-]+)+\b"), "[email]"),
    # Long opaque strings: tokens, hashes, keys
    (re.compile(r"\b[A-Za-z0-9_-]{32,}\b"), "[token]"),
]


def scrub(text):
    for pattern, replacement in SCRUBS:
        text = pattern.sub(replacement, text)
    return text


def crash_summary(record):
    """The error email's text: what failed, where, the error and its traceback, cleaned. It deliberately leaves out
    what Django's own report adds (the request's query, cookies, headers and IP, the settings, local variables): the
    log keeps the full record, and the time and path find it there."""
    lines = [
        f"What failed: {scrub(record.getMessage())}",
        f"When (UTC): {datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(timespec='seconds')}",
        f"Logger: {record.name}",
    ]
    request = getattr(record, "request", None)
    if request is not None:
        # request.path has no query string: a query may carry a token.
        lines.append(f"Request: {getattr(request, 'method', '?')} {scrub(getattr(request, 'path', '?'))}")
    if record.exc_info and record.exc_info[0] is not None:
        error_type, error, trace = record.exc_info
        lines.append(f"Error: {error_type.__name__}: {scrub(str(error))}")
        trace_lines = scrub("".join(traceback.format_exception(error_type, error, trace))).splitlines()
        if len(trace_lines) > MAX_TRACEBACK_LINES:
            skipped = len(trace_lines) - MAX_TRACEBACK_LINES
            trace_lines = [f"... {skipped} earlier lines", *trace_lines[-MAX_TRACEBACK_LINES:]]
        lines += ["", *trace_lines]
    lines += [
        "",
        "Only a summary is emailed. The full entry is in the API log (API runbook §4).",
        "Each kind of error is emailed at most once every 10 minutes.",
    ]
    return "\n".join(lines)


class CrashesOnly(logging.Filter):
    """For the error emails: only records with an exception (a crash), not 4xx or handled 5xx responses, and
    each kind (logger and exception type) at most once every 10 minutes per process, so an outage sends a few
    emails, not hundreds."""

    QUIET_SECONDS = 600

    def __init__(self):
        super().__init__()
        self._last_sent = {}  # (logger name, exception type) -> time.monotonic()

    def filter(self, record):
        if not record.exc_info or record.exc_info[0] is None:
            return False
        if getattr(record, "status_code", 500) < 500:  # e.g. a bad Host header: a 400, not a crash
            return False
        kind = (record.name, record.exc_info[0].__name__)
        now = time.monotonic()
        last = self._last_sent.get(kind)
        if last is not None and now - last < self.QUIET_SECONDS:
            return False
        self._last_sent[kind] = now
        return True


class BackgroundAdminEmailHandler(AdminEmailHandler):
    """AdminEmailHandler that emails a cleaned summary (crash_summary) instead of Django's full report, which
    carries the request's cookies, query and IP. It builds the summary in the logging thread (it may read the
    request) but sends it from one background thread, so a request never waits on SMTP: a slow or blocked mail
    server can't push a long simulation past the gateway's timeout. Emails still queued when the process exits are
    sent before it ends."""

    _sender = ThreadPoolExecutor(max_workers=1, thread_name_prefix="error-email")

    def emit(self, record):
        if not settings.ADMINS:
            return
        subject = self.format_subject(f"{record.levelname}: {scrub(record.getMessage())}")
        self.send_mail(subject, crash_summary(record), fail_silently=True)

    def send_mail(self, subject, message, *args, **kwargs):
        self._sender.submit(super().send_mail, subject, message, *args, **kwargs)

    @classmethod
    def wait_until_sent(cls):
        """Blocks until every email queued so far is sent (or has failed). For tests."""
        cls._sender.submit(lambda: None).result()
