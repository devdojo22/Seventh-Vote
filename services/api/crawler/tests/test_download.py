import hashlib
import io
import tempfile
from pathlib import Path
from datetime import timedelta
from unittest.mock import patch

import httpx
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from crawler.download import COLUMNS, HUB_URL, download_city_files, due, fetch, read_meeting_page
from crawler.models import Document

BASE = "https://memphistn.gov/wp-content/uploads"
AGENDA = f"{BASE}/2026/10/Regular-Agenda.pdf"
DRAFT = f"{BASE}/2026/10/draft-minutes.pdf"
SIGNED = f"{BASE}/2026/11/signed-minutes.pdf"
HEADER = "<tr>" + "".join(f"<td>{column}</td>" for column in COLUMNS) + "</tr>"


def row(*cells):
    return "<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>"


def page(*rows, header=HEADER):
    return f"<html><body><table>{header}{''.join(rows)}</table></body></html>"


def meeting_row(day, agenda=AGENDA, minutes=DRAFT):
    # The minutes cell links the same file three times, as the city's page does.
    minutes_cell = "".join(f'<a href="{minutes}">{part}</a>' for part in ("20 Oct,", "2026", "Minutes"))
    return row(day.strftime("%B %d, %Y"), f'<a href="{agenda}">Regular Agenda</a>', '<a href="/docs.pdf">Docs</a>',
               "", "", minutes_cell, "")


class FakeCity:
    """The city's server: the meeting page and the files, with ETags. Set .files[url] = bytes or a status code."""

    def __init__(self, html, files):
        self.html, self.files, self.requests = html, files, []

    def __call__(self, request):
        url = str(request.url)
        self.requests.append(url)
        if url == HUB_URL:
            return httpx.Response(200, content=self.html.encode()) if isinstance(self.html, str) else \
                httpx.Response(self.html)
        body = self.files[url]
        if isinstance(body, int):
            return httpx.Response(body)
        etag = f'"{hashlib.md5(body).hexdigest()}"'
        if request.headers.get("If-None-Match") == etag:
            return httpx.Response(304)
        return httpx.Response(200, content=body, headers={"ETag": etag})

    @property
    def client(self):
        return httpx.Client(transport=httpx.MockTransport(self))


@patch("crawler.download.time.sleep")
class FetchTests(SimpleTestCase):
    def answering(self, *responses):
        answers = list(responses)
        return httpx.Client(transport=httpx.MockTransport(lambda request: answers.pop(0)))

    def test_an_unchanged_file_is_not_downloaded_again(self, sleep):
        answer = fetch(self.answering(httpx.Response(304)), SIGNED, "pdf", etag='"x"')
        self.assertEqual(answer["outcome"], "unchanged")

    def test_a_refusal_for_a_moment_is_tried_again(self, sleep):
        answer = fetch(self.answering(httpx.Response(403), httpx.Response(200, content=b"%PDF-1.7")), SIGNED, "pdf")
        self.assertEqual(answer["outcome"], "downloaded")
        self.assertIn(30, [call.args[0] for call in sleep.call_args_list])

    def test_a_refusal_every_time_is_couldnt_check_never_unchanged(self, sleep):
        answer = fetch(self.answering(*[httpx.Response(403)] * 3), SIGNED, "pdf")
        self.assertEqual((answer["outcome"], answer["reason"]),
                         ("couldnt_check", "the server answered 403 (tried 3 times)"))

    def test_the_bot_check_is_named_plainly(self, sleep):
        challenge = httpx.Response(403, headers={"Cf-Mitigated": "challenge"})
        answer = fetch(self.answering(challenge, challenge, challenge), SIGNED, "pdf")
        self.assertEqual(answer["reason"], "blocked by the city's bot check (Cloudflare) (tried 3 times)")

    def test_a_page_instead_of_the_pdf_is_couldnt_check(self, sleep):
        page_ = httpx.Response(200, content=b"<html>Checking your browser</html>")
        answer = fetch(self.answering(page_, page_, page_), SIGNED, "pdf")
        self.assertEqual(answer["outcome"], "couldnt_check")

    def test_not_found_is_not_tried_again(self, sleep):
        answer = fetch(self.answering(httpx.Response(404)), SIGNED, "pdf")
        self.assertEqual(answer["reason"], "the server answered 404")


class ReadMeetingPageTests(SimpleTestCase):
    def test_keeps_agendas_and_minutes_by_column_and_skips_document_packets(self):
        links, problems = read_meeting_page(page(meeting_row(timezone.datetime(2026, 10, 20).date())))
        self.assertEqual(problems, [])
        day = timezone.datetime(2026, 10, 20).date()
        self.assertEqual(links, [(day, "agenda", "Regular Agenda", AGENDA), (day, "minutes", "Minutes", DRAFT)])

    def test_a_row_without_a_date_continues_the_meeting_above(self):
        more = row("", '<a href="/add-ons.pdf">Add-ons</a>', "", "", "", "", "")
        links, _ = read_meeting_page(page(meeting_row(timezone.datetime(2026, 10, 20).date()), more))
        self.assertIn("https://memphistn.gov/add-ons.pdf", [link[3] for link in links])

    def test_reads_a_date_without_a_space_after_the_comma(self):
        links, _ = read_meeting_page(page(row("August 20,2024", '<a href="/a.pdf">Agenda</a>', "", "", "", "", "")))
        self.assertEqual(links[0][0], timezone.datetime(2024, 8, 20).date())

    def test_an_unreadable_date_or_other_columns_are_flagged_never_guessed(self):
        links, problems = read_meeting_page(page(row("Augst 20 2024", '<a href="/a.pdf">A</a>', "", "", "", "", "")))
        self.assertEqual((links, problems), ([], ["Unreadable meeting date: 'Augst 20 2024'"]))
        header = HEADER.replace("<td>Minutes</td>", "<td>Approved Minutes</td>")
        links, problems = read_meeting_page(page(meeting_row(timezone.localdate()), header=header))
        self.assertIn("unexpected columns", problems[0])
        self.assertEqual(links, [])

    def test_two_different_files_with_the_same_label_are_both_kept(self):
        two = row("October 20, 2026", '<a href="/a.pdf">Agenda</a><a href="/b.pdf">Agenda</a>', "", "", "", "", "")
        links, _ = read_meeting_page(page(two))
        self.assertEqual([link[2] for link in links], ["Agenda", "Agenda (2)"])


@patch("crawler.download.time.sleep")
class DownloadCityFilesTests(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        settings_ = override_settings(SOURCE_FILES_DIR=folder.name)
        settings_.enable()
        self.addCleanup(settings_.disable)
        self.meeting = timezone.localdate() - timedelta(days=10)
        self.city = FakeCity(page(meeting_row(self.meeting)), {AGENDA: b"%PDF-1 agenda", DRAFT: b"%PDF-1 draft"})
        self.said = []

    def crawl(self):
        download_city_files(self.meeting - timedelta(days=365), self.city.client, report=self.said.append)

    def test_downloads_each_document_and_running_it_twice_changes_nothing(self, sleep):
        self.crawl()
        self.assertEqual(sorted(Document.objects.values_list("kind", "title")),
                         [("agenda", "Regular Agenda"), ("minutes", "Minutes")])
        hashes = set(Document.objects.values_list("file_hash", flat=True))
        self.crawl()
        self.assertEqual(set(Document.objects.values_list("file_hash", flat=True)), hashes)
        self.assertEqual(self.city.requests.count(DRAFT), 2)  # asked again, answered "unchanged"

    def test_a_changed_file_is_read_again(self, sleep):
        self.crawl()
        Document.objects.update(text="old pages", read_at=timezone.now())
        self.city.files[DRAFT] = b"%PDF-1 draft, corrected"
        self.crawl()
        minutes = Document.objects.get(kind="minutes")
        self.assertEqual((minutes.text, minutes.read_at), ("", None))
        self.assertIn("Changed, new copy saved: ", " ".join(self.said))

    def test_signed_minutes_under_a_new_link_are_the_same_document(self, sleep):
        self.crawl()
        self.city.html = page(meeting_row(self.meeting, minutes=SIGNED))
        self.city.files[SIGNED] = b"%PDF-1 signed"
        self.crawl()
        minutes = Document.objects.get(kind="minutes")
        self.assertEqual(minutes.url, SIGNED)
        self.assertEqual(minutes.file_hash, hashlib.sha256(b"%PDF-1 signed").hexdigest())

    def test_an_unreadable_meeting_page_changes_nothing(self, sleep):
        self.city.html = 503
        self.crawl()
        self.assertIn("Couldn't read the city's meeting page", self.said[0])
        self.assertFalse(Document.objects.exists())

    def test_a_document_that_couldnt_be_checked_is_tried_again_next_run(self, sleep):
        self.city.files[DRAFT] = 404
        self.crawl()
        minutes = Document.objects.get(kind="minutes")
        self.assertEqual((minutes.checked_at, minutes.file_hash), (None, ""))
        self.assertIn("Couldn't check", " ".join(self.said))


class DueTests(SimpleTestCase):
    def test_recent_meetings_every_run_older_ones_weekly_a_new_link_at_once(self):
        today = timezone.localdate()
        old = Document(date=today - timedelta(days=200), file_hash="a" * 64,
                       checked_at=timezone.now() - timedelta(days=2))
        self.assertFalse(due(old, today))
        old.checked_at = timezone.now() - timedelta(days=8)
        self.assertTrue(due(old, today))
        old.checked_at = None  # a new link
        self.assertTrue(due(old, today))
        old.date, old.checked_at = today - timedelta(days=10), timezone.now()
        self.assertTrue(due(old, today))


@override_settings(SOURCE_FILES_DIR=tempfile.mkdtemp())
class ImportFilesTests(TestCase):
    def setUp(self):
        self.minutes = Document.objects.create(date="2026-10-20", kind="minutes", title="Minutes", url=SIGNED)
        self.folder = Path(tempfile.mkdtemp())

    def add(self, **files):
        for name, body in files.items():
            (self.folder / name).write_bytes(body)
        out = io.StringIO()
        call_command("import_files", str(self.folder), stdout=out)
        return out.getvalue()

    def test_a_file_named_like_a_link_on_the_citys_page_is_added_and_read_by_the_next_crawl(self):
        said = self.add(**{"signed-minutes.pdf": b"%PDF-1.7 minutes", "Agenda-Documents.pdf": b"%PDF-1.7 packet",
                           "notes.txt": b"hello"})
        self.assertIn("1 added, 0 we already had, 2 other files left alone", said)
        self.minutes.refresh_from_db()
        self.assertEqual((self.minutes.file_hash, self.minutes.read_at),
                         (hashlib.sha256(b"%PDF-1.7 minutes").hexdigest(), None))

    def test_running_it_twice_or_with_a_second_download_changes_nothing(self):
        self.add(**{"signed-minutes.pdf": b"%PDF-1.7 minutes"})
        said = self.add(**{"signed-minutes (1).pdf": b"%PDF-1.7 minutes"})
        self.assertIn("0 added, 2 we already had", said)

    def test_a_page_saved_instead_of_the_pdf_is_left_alone(self):
        said = self.add(**{"signed-minutes.pdf": b"<html>Checking your browser</html>"})
        self.assertIn("0 added", said)
        self.minutes.refresh_from_db()
        self.assertEqual(self.minutes.file_hash, "")

    def test_the_saved_meeting_page_adds_meetings_not_seen_yet(self):
        day = timezone.datetime(2026, 12, 8).date()
        (self.folder / "City Council Meeting Agenda.html").write_text(page(meeting_row(day)))
        said = self.add(**{"draft-minutes.pdf": b"%PDF-1.7 draft"})
        self.assertIn("1 added", said)
        self.assertTrue(Document.objects.filter(date=day, kind="minutes", url=DRAFT).exclude(file_hash="").exists())
