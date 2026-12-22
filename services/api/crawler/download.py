"""Daily crawl, step 1: read the city's meeting page and download new or changed agendas and minutes.

The page has one table per year, one row per meeting, with the columns in COLUMNS. We keep the regular meeting
agendas and the minutes. A link's kind comes from its column, never its file name. A table with other columns is
flagged for a person.

Polite: 10 seconds between requests (robots.txt asks for it), and an unchanged file is not downloaded again (ETag /
Last-Modified). A blocked request is reported, never worked around; files can be added by hand (import_files)."""

import hashlib
import time
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin

import httpx
from django.conf import settings
from django.utils import timezone

from crawler.models import Document

HUB_URL = "https://memphistn.gov/city-council-meeting-agenda/"
COLUMNS = ["Meeting Date", "Regular Meeting Agenda", "Regular Meeting Documents", "Committee Meeting Agenda",
           "Committee Meeting Documents", "Minutes", "Special Items"]
KIND_BY_COLUMN = {"Regular Meeting Agenda": Document.Kind.AGENDA, "Minutes": Document.Kind.MINUTES}
CITY_KINDS = list(KIND_BY_COLUMN.values())
START = date(2024, 1, 1)  # the first meeting we keep

WAIT_SECONDS = 10
RETRY_WAITS = (30, 120)  # before the 2nd and 3rd try
# Cloudflare sometimes refuses for a moment (403), then lets the same request through.
TRY_AGAIN_STATUSES = {403, 408, 429, 500, 502, 503, 504}
MAX_BYTES = 50 * 1024 * 1024

# Recent meetings are checked every run, older ones once a week (signed minutes can replace a draft).
RECENT_DAYS = 90
OLDER_EVERY_DAYS = 7


# --- Asking the city's server ---

last_request_at = 0.0


def fetch(client: httpx.Client, url: str, kind: str, etag: str = "", last_modified: str = "") -> dict:
    """kind is "pdf", "html" or "xml". Returns {"outcome": "downloaded" | "unchanged" | "couldnt_check", "body",
    "etag", "last_modified", "reason"}. A short refusal or no answer is tried 3 times."""
    headers = {}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    for wait in (0, *RETRY_WAITS):
        time.sleep(wait)
        answer = _fetch_once(client, url, kind, headers)
        if not answer.pop("try_again", False):
            return answer
    answer["reason"] += f" (tried {1 + len(RETRY_WAITS)} times)"
    return answer


def _fetch_once(client, url, kind, headers) -> dict:
    global last_request_at
    waited = time.monotonic() - last_request_at
    if waited < WAIT_SECONDS:
        time.sleep(WAIT_SECONDS - waited)
    last_request_at = time.monotonic()

    def couldnt_check(reason, try_again=False):
        return {"outcome": "couldnt_check", "reason": reason, "try_again": try_again}

    try:
        response = client.get(url, headers=headers)
    except httpx.HTTPError as error:
        return couldnt_check(f"no answer ({type(error).__name__})", try_again=True)
    if response.status_code == 304:
        return {"outcome": "unchanged"}
    if response.headers.get("cf-mitigated") == "challenge":
        return couldnt_check("blocked by the city's bot check (Cloudflare)", try_again=True)
    if response.status_code != 200:
        return couldnt_check(f"the server answered {response.status_code}",
                             try_again=response.status_code in TRY_AGAIN_STATUSES)
    body = response.content
    if len(body) > MAX_BYTES:
        return couldnt_check("larger than 50 MB")
    if not looks_like(kind, body):  # a blocked request can be a 200 "checking your browser" page
        return couldnt_check(f"the answer was not a {kind} file", try_again=True)
    return {"outcome": "downloaded", "body": body, "etag": response.headers.get("ETag", ""),
            "last_modified": response.headers.get("Last-Modified", "")}


def looks_like(kind: str, body: bytes) -> bool:
    if kind == "pdf":
        return body[:5].lower() == b"%pdf-"
    return (b"<html" if kind == "html" else b"<urlset") in body[:2000].lower()


def new_client() -> httpx.Client:
    return httpx.Client(headers={"User-Agent": settings.CRAWLER_USER_AGENT}, follow_redirects=True, timeout=60)


# --- Reading the meeting page ---

class _TableReader(HTMLParser):
    """Every table as rows of cells; a cell is [text, [(href, link text)]]."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables, self.cell, self.link = [], None, None

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.tables.append([])
        elif tag == "tr" and self.tables:
            self.tables[-1].append([])
        elif tag in ("td", "th") and self.tables and self.tables[-1]:
            self.cell = ["", []]
            self.tables[-1][-1].append(self.cell)
        elif tag == "a" and self.cell is not None:
            self.link = [dict(attrs).get("href") or "", ""]

    def handle_endtag(self, tag):
        if tag in ("td", "th"):
            self.cell = None
        elif tag == "a" and self.link is not None:
            if self.cell is not None and self.link[0]:
                self.cell[1].append(tuple(self.link))
            self.link = None

    def handle_data(self, data):
        if self.cell is not None:
            self.cell[0] += data
        if self.link is not None:
            self.link[1] += data


def _clean(text: str) -> str:
    return " ".join(text.replace("–", "-").replace("—", "-").split())


def _meeting_date(text: str) -> date | None:
    text = _clean(text.replace(",", ", "))  # the page has "August 20,2024"
    for pattern in ("%B %d, %Y", "%B %d %Y"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            pass
    return None


def read_meeting_page(html: str) -> tuple[list[tuple], list[str]]:
    """([(meeting date, kind, label, url)], [problem])."""
    reader = _TableReader()
    reader.feed(html)
    links, problems, meeting_tables = [], [], 0

    for table in reader.tables:
        header = [_clean(cell[0]) for cell in table[0]] if table else []
        if header[:1] != ["Meeting Date"]:
            continue  # not a meeting table
        meeting_tables += 1
        if header != COLUMNS:
            problems.append(f"A meeting table has unexpected columns: {' | '.join(header)}")
            continue
        meeting_date = None
        for row in table[1:]:
            if len(row) != len(COLUMNS):
                first = _clean(row[0][0])[:60] if row else ""
                problems.append(f"A row has {len(row)} cells instead of {len(COLUMNS)}: {first}")
                meeting_date = None  # so the next row isn't put under the wrong meeting
                continue
            date_text = _clean(row[0][0])
            if date_text:
                meeting_date = _meeting_date(date_text)
                if meeting_date is None:
                    problems.append(f"Unreadable meeting date: {date_text!r}")
                    continue
            elif meeting_date is None:
                continue
            # A row with no date has more files of the meeting above it.
            for column, (_, cell_links) in zip(COLUMNS, row):
                kind = KIND_BY_COLUMN.get(column)
                if not kind:
                    continue
                # The minutes cell links one file three times ("06 Oct," "2026" "Minutes"): one link.
                labels = {}
                for href, text in cell_links:
                    labels.setdefault(urljoin(HUB_URL, href.strip()), []).append(_clean(text))
                for url, parts in labels.items():
                    # Minutes are always labelled "Minutes", so an edit to their link text isn't a new document.
                    label = _clean(" ".join(parts)) if kind != "minutes" else ""
                    links.append((meeting_date, kind, label or column, url))

    if not meeting_tables:
        problems.append("No meeting table found on the page.")
    return _one_per_document(links), problems


def _one_per_document(links: list[tuple]) -> list[tuple]:
    """One link per file. Two files with the same label get " (2)", " (3)"... in page order."""
    seen, counts, result = set(), {}, []
    for meeting_date, kind, label, url in links:
        if (meeting_date, kind, url) in seen:
            continue
        seen.add((meeting_date, kind, url))
        counts[(meeting_date, kind, label)] = counts.get((meeting_date, kind, label), 0) + 1
        number = counts[(meeting_date, kind, label)]
        result.append((meeting_date, kind, label if number == 1 else f"{label} ({number})", url))
    return result


# --- Saving the links and downloading the files ---

def save_links(links: list[tuple], report=print) -> None:
    """Adds the documents on the city's page. A document under a new link (signed minutes) keeps its row."""
    for meeting_date, kind, label, url in links:
        document = Document.objects.filter(kind=kind, date=meeting_date, title=label).first()
        if document is not None and document.url == url:
            continue
        if Document.objects.filter(url=url).exists():
            report(f"Problem: {url} is listed for two documents; it is kept for the first one only.")
        elif document is None:
            Document.objects.create(kind=kind, date=meeting_date, title=label, url=url)
        else:
            report(f"New link for {document}: {url}")
            document.url, document.etag, document.last_modified, document.checked_at = url, "", "", None
            document.save()


def download_city_files(since: date, client: httpx.Client, report=print) -> None:
    """Reads the meeting page, then downloads new or changed files. If the page is blocked, the saved files are used."""
    page = fetch(client, HUB_URL, "html")
    if page["outcome"] != "downloaded":
        report(f"Couldn't read the city's meeting page: {page['reason']}. The files we already have are used.")
        return
    links, problems = read_meeting_page(page["body"].decode("utf-8", errors="replace"))
    for problem in problems:
        report(f"Problem on the city's meeting page: {problem}")
    save_links([link for link in links if link[0] >= since], report)

    today = timezone.localdate()
    for document in Document.objects.filter(kind__in=CITY_KINDS, date__gte=since):
        if due(document, today):
            download(document, client, report)


def due(document: Document, today: date) -> bool:
    """New files and new links now; recent meetings every run; older ones once a week."""
    if not document.file_hash or document.checked_at is None:
        return True
    if (today - document.date).days <= RECENT_DAYS:
        return True
    return (today - timezone.localdate(document.checked_at)).days >= OLDER_EVERY_DAYS


def download(document: Document, client: httpx.Client, report=print) -> None:
    answer = fetch(client, document.url, "pdf", etag=document.etag, last_modified=document.last_modified)
    if answer["outcome"] == "couldnt_check":
        report(f"Couldn't check {document}: {answer['reason']}")  # checked_at stays: tried again next run
        return
    if answer["outcome"] == "downloaded":
        keep_file(document, answer["body"], report)
        document.etag, document.last_modified = answer["etag"], answer["last_modified"]
    document.checked_at = timezone.now()
    document.save()


def keep_file(document: Document, body: bytes, report=print) -> bool:
    """Makes the file the document's copy; a new one is read again. Returns whether it was new. The caller saves."""
    file_hash = hashlib.sha256(body).hexdigest()
    if file_hash == document.file_hash:
        return False
    save_file(body, file_hash)
    report(f"{'Changed, new copy saved' if document.file_hash else 'Downloaded'}: {document}")
    document.file_hash, document.text, document.read_at, document.problem = file_hash, "", None, ""
    return True


def save_file(body: bytes, file_hash: str) -> None:
    """Saved once, named by its hash. Written to a temporary name first, so a crash never leaves half a file."""
    folder = Path(settings.SOURCE_FILES_DIR)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{file_hash}.pdf"
    if not path.exists():
        temporary = folder / f"{file_hash}.part"
        temporary.write_bytes(body)
        temporary.replace(path)
