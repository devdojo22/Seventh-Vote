"""Add agendas and minutes downloaded by hand, when the city's bot check blocks the crawler. The next crawl reads them.

    docker compose run --rm -v C:/Users/me/Downloads:/in api python manage.py import_files /in

Each PDF is matched by file name to a link on the city's meeting page, so its date and kind are never guessed. For
new meetings, save the meeting page in the same folder (Ctrl+S, as .html). Other files are left alone."""

import re
from pathlib import Path
from urllib.parse import unquote

from django.core.management.base import BaseCommand

from crawler.download import CITY_KINDS, START, keep_file, read_meeting_page, save_links
from crawler.models import Document


def file_name(url: str) -> str:
    return unquote(url.rsplit("/", 1)[-1]).lower()


class Command(BaseCommand):
    help = "Add the agendas and minutes in a folder of PDFs downloaded by hand from the city's meeting page."

    def add_arguments(self, parser):
        parser.add_argument("folder", type=Path)

    def handle(self, *args, folder, **options):
        report = self.stdout.write
        for page in sorted(folder.glob("*.htm*")):
            links, problems = read_meeting_page(page.read_text(errors="replace"))
            save_links([link for link in links if link[0] >= START], report)
            report(f"Read the meeting page {page.name}: {len(links)} links, {len(problems)} problems")

        documents = {}
        for document in Document.objects.filter(kind__in=CITY_KINDS):
            documents.setdefault(file_name(document.url), []).append(document)

        added = already = skipped = 0
        for path in sorted(folder.iterdir()):
            name = re.sub(r" \(\d+\)(?=\.pdf$)", "", path.name.lower())  # "minutes (1).pdf": downloaded twice
            matches = documents.get(name, [])
            body = path.read_bytes() if matches and path.is_file() else b""
            if not body.startswith(b"%PDF-"):
                skipped += 1
                continue
            for document in matches:
                if not keep_file(document, body, report):
                    already += 1
                    continue
                document.etag = document.last_modified = ""  # the next download compares it with the city's
                document.save()
                added += 1
        report(f"{added} added, {already} we already had, {skipped} other files left alone. "
               "Run crawl_council to read the new ones.")
