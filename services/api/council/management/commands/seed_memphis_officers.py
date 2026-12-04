"""Add the Memphis City Council officer terms (2026 and 2027 Chair and Vice Chair, and the Chair Emeritus) to a
workspace, matching members by slug. Run import_memphis first so the members exist.

    python manage.py seed_memphis_officers --dry-run
    python manage.py seed_memphis_officers

A workspace that already has any officer terms is left alone, so running it again is safe.
"""

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from council.management.commands.import_memphis import DEFAULT_WORKSPACE, IMPORT_USER_ID
from council.management.commands.import_memphis import Command as ImportMemphis
from council.models import CouncilOfficer, Member
from council.serializers import CouncilOfficerSerializer

ANNOUNCEMENT_2027 = "https://www.instagram.com/p/DgapG7FMqf7/"

# (member slug, office, title, start, end, source label, source url)
TERMS = [
    ("jana-swearengen-washington", "chair", "Chairwoman", "2026-01-01", "2026-12-31",
     "Council recap, Jan 13, 2026", ""),
    ("chase-carlisle", "viceChair", "Vice Chairman", "2026-01-01", "2026-12-31",
     "City of Memphis district page", ""),
    ("jb-smiley-jr", "chairEmeritus", "Chair Emeritus", None, None,
     "Member's office", ""),
    ("michalyn-easter-thomas", "chair", "Chairwoman", "2027-01-01", "2027-12-31",
     "Council announcement, Dec 1, 2026", ANNOUNCEMENT_2027),
    ("philip-spinosa", "viceChair", "Vice Chairman", "2027-01-01", "2027-12-31",
     "Council announcement, Dec 1, 2026", ANNOUNCEMENT_2027),
]


class Command(BaseCommand):
    help = "Add the Memphis council officer terms to a workspace."

    def add_arguments(self, parser):
        parser.add_argument(
            "--workspace", default=DEFAULT_WORKSPACE, help=f"Workspace slug (default: {DEFAULT_WORKSPACE})."
        )
        parser.add_argument("--dry-run", action="store_true", help="Validate and roll back; nothing is saved.")

    def handle(self, *args, workspace, dry_run, **options):
        workspace_id = ImportMemphis()._workspace_id(workspace)

        if CouncilOfficer.objects.filter(workspace_id=workspace_id).exists():
            self.stdout.write(self.style.WARNING(f"Skipped: {workspace} already has officer terms."))
            return

        members = {
            m.slug: m
            for m in Member.objects.filter(
                workspace_id=workspace_id, slug__in=[t[0] for t in TERMS], archived_at__isnull=True
            )
        }
        missing = sorted({t[0] for t in TERMS} - set(members))
        if missing:
            raise CommandError(f"Nothing was added. Members not in {workspace}: {', '.join(missing)}. "
                               "Run import_memphis first.")

        with transaction.atomic():
            for slug, office, title, start, end, source_label, source_url in TERMS:
                serializer = CouncilOfficerSerializer(
                    data={
                        "office": office,
                        "memberId": str(members[slug].id),
                        "title": title,
                        "startDate": start,
                        "endDate": end,
                        "sourceLabel": source_label,
                        "sourceUrl": source_url,
                    },
                    context={"workspace_id": workspace_id},
                )
                if not serializer.is_valid():
                    raise CommandError(f"Nothing was added. {slug} ({office}): {serializer.errors}")
                serializer.save(workspace_id=workspace_id, created_by=IMPORT_USER_ID)
                self.stdout.write(f"  {'valid' if dry_run else 'added'} {title}: {members[slug].name}")
            if dry_run:
                transaction.set_rollback(True)

        verb = "would be added (dry run, nothing saved)" if dry_run else "added"
        self.stdout.write(self.style.SUCCESS(f"{len(TERMS)} officer terms {verb} to {workspace}."))
