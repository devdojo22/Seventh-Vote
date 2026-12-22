"""List votes in a dossier twice, once from a person and once from the crawler. Changes nothing.

    python manage.py find_duplicate_votes"""

from django.core.management.base import BaseCommand

from council.models import Dossier
from crawler.dossiers import likely_duplicates


class Command(BaseCommand):
    help = "List votes that are in a dossier twice, once from a person and once from the crawler. Changes nothing."

    def handle(self, *args, **options):
        pairs = likely_duplicates(Dossier.objects.filter(member__archived_at__isnull=True).order_by("member__slug"))
        for slug, entered, crawled in pairs:
            self.stdout.write(f"{slug}, {entered.date}, voted {entered.outcome}\n"
                              f"  person:  {entered.title}\n"
                              f"  crawler: {crawled.title[:150]}\n"
                              f"           {crawled.description}\n")
        self.stdout.write(f"{len(pairs)} likely duplicates. Keep one of each pair by editing the member's dossier.")
