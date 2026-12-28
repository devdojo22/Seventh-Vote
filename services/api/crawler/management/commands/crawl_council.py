"""The daily crawl, 5 PM Pakistan time by cron (docs/runbook-api.md). No Claude. Running it twice changes nothing.

1. Download new or changed agendas and minutes (download.py).
2. Read the votes in new minutes into dossier drafts (votes.py, dossiers.py) and the items of new agendas
   (agendas.py). What fails a check is flagged for a person (Document.problem).
3. Read the Local Memphis news feed (news.py).
4. Mondays or --search: Google News per member and new meeting videos, through SerpAPI (news.py, videos.py).

    python manage.py crawl_council [--search] [--since YYYY-MM-DD]"""

import logging
from datetime import date

from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone

from crawler.agendas import read_new_agendas
from crawler.dossiers import add_new_votes
from crawler.download import START, download_city_files, new_client
from crawler.models import CrawlRun, Document
from crawler.news import read_local_memphis, search_news
from crawler.videos import find_videos

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = "Collect the council's agendas, minutes, votes, news and meeting videos, and save them."

    def add_arguments(self, parser):
        parser.add_argument("--since", type=date.fromisoformat, default=START,
                            help="Only meetings on or after this date (YYYY-MM-DD). Default 2024-01-01.")
        parser.add_argument("--search", action="store_true", help="Run the SerpAPI searches today, not only Mondays.")

    def handle(self, *args, since, search, **options):
        run = CrawlRun.objects.create()
        lines = []

        def report(line):
            self.stdout.write(line)
            lines.append(line)

        try:
            client = new_client()
            download_city_files(since, client, report)
            add_new_votes(report)
            read_new_agendas(report)
            read_local_memphis(client, report)
            if settings.SERPAPI_API_KEY and (search or timezone.localdate().weekday() == 0):
                search_news(client, report)
                find_videos(client, report)
            problems = Document.objects.exclude(problem="").count()
            report(f"Done. {problems} documents have a problem for a person to look at (Django admin, Documents).")
            run.status = CrawlRun.Status.DONE
        except Exception as error:
            report(f"Failed: {type(error).__name__}: {error}")
            logger.exception("Crawl run %s failed", run.id)  # also emailed (core/settings.py, Error emails)
            run.status = CrawlRun.Status.FAILED
            raise
        finally:
            run.log, run.finished_at = "\n".join(lines), timezone.now()
            run.save()
