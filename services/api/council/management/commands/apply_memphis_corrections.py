"""Bring a workspace that was imported from an earlier Memphis research snapshot up to the verified M3 corrections
now in council/fixtures/memphis_snapshot.json:

- names with the title the council's roster uses ("Dr. Jeff Warren"),
- the 2026 and 2027 leadership text, and the officer terms' sources,
- Jana Swearengen-Washington's Oct 20, 2026 votes (signed minutes pp. 8364-8365),
- votes written "Yes." / "No." that the earlier import stored with no outcome,
- motions to hold marked as procedural votes, not positions on the merits,
- source names that say when a link is an AI-generated summary or an unverified copy.

    python manage.py apply_memphis_corrections --dry-run
    python manage.py apply_memphis_corrections

Each changed dossier gets one new version (Draft, so it goes through review); earlier versions are kept as they
are. Nothing a person has since edited is overwritten: a name, leadership text or record that no longer matches
what the earlier import wrote is reported and left alone. Running it again changes nothing.
"""

import json

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from council import provenance, services
from council.management.commands.import_memphis import (
    DEFAULT_WORKSPACE,
    IMPORT_USER_ID,
    _key_record,
    _name_key,
)
from council.management.commands.import_memphis import Command as ImportMemphis
from council.management.commands.seed_memphis_officers import SUPERSEDED_SOURCE_LABELS, TERMS
from council.models import CouncilOfficer, Dossier, KeyRecord
from council.serializers import DossierContentSerializer, DossierVersionSerializer

CHANGE_NOTE = "Verified corrections from the official council record (M3): {}."

# Leadership text as the earlier snapshot imported it; only text that still starts this way is replaced.
PREVIOUS_LEADERSHIP = {
    "jana-swearengen-washington": "none for 2027 (Chairwoman during 2026;",
    "chase-carlisle": "none for 2027 (Philip Spinosa announced as 2027 Vice Chairman",
    "michalyn-easter-thomas": "Chairwoman (2027 calendar year, announced by the council Dec. 1, 2026)",
    "philip-spinosa": "Vice Chairman (2027 calendar year, announced by the council Dec. 1, 2026;",
}
# Records the earlier snapshot was missing, added unless the dossier already has a record with the same title.
ADDED_RECORDS = {
    "jana-swearengen-washington": (
        "jana-swearengen-washington-vote-13",
        "jana-swearengen-washington-vote-14",
        "jana-swearengen-washington-vote-15",
    ),
}
_RECLASSIFIABLE = {KeyRecord.RecordType.VOTE, KeyRecord.RecordType.OTHER}


def _without_honorific(name: str) -> str:
    return _name_key(" ".join(w for w in name.split() if w.lower() not in services.HONORIFICS))


def _relabel(item: dict, changes: list[str]) -> None:
    if not isinstance(item, dict) or "sourceName" not in item:
        return
    labelled = provenance.source_name(item["sourceName"], item.get("sourceUrl", ""))
    if labelled != item["sourceName"]:
        item["sourceName"] = labelled
        changes.append("source label")


def correct_content(content: dict, snapshot: dict) -> tuple[dict, list[str], list[str]]:
    """The corrected content of one dossier, what changed, and what was skipped because a person edited it."""
    content = json.loads(json.dumps(content))  # plain, independent copy
    changes, skipped = [], []
    slug = snapshot["id"]

    if content["name"] != snapshot["name"]:
        if _without_honorific(content["name"]) == _without_honorific(snapshot["name"]):
            content["name"] = snapshot["name"]
            changes.append("name")
        else:
            skipped.append(f"name {content['name']!r} was edited")

    previous = PREVIOUS_LEADERSHIP.get(slug)
    if previous and content["leadershipRole"] != snapshot["leadership_role"]:
        if content["leadershipRole"].startswith(previous):
            content["leadershipRole"] = snapshot["leadership_role"]
            changes.append("leadership role")
        else:
            skipped.append("leadership role was edited")

    records = content["keyRecords"]
    titles_seen = [v["item"] for v in snapshot["key_votes"]]
    expected = {v["item"]: _key_record(v) for v in snapshot["key_votes"] if titles_seen.count(v["item"]) == 1}
    for record in records:
        target = expected.get(record["title"])
        if target is None or record["type"] not in _RECLASSIFIABLE:
            continue
        procedural = target["type"] == KeyRecord.RecordType.PROCEDURAL_VOTE
        if record["type"] == KeyRecord.RecordType.OTHER and record["outcome"] == "none" and target["outcome"] != "none":
            # The earlier import read "Yes." / "No." (with a full stop) as no outcome at all.
            record["type"], record["outcome"] = target["type"], target["outcome"]
            changes.append("procedural vote" if procedural else "vote outcome")
        elif procedural and record["type"] != target["type"]:
            record["type"] = target["type"]
            changes.append("procedural vote")

    titles = {record["title"] for record in records}
    by_id = {v["id"]: v for v in snapshot["key_votes"]}
    for record_id in ADDED_RECORDS.get(slug, ()):
        vote = by_id.get(record_id)
        if vote is None:
            raise CommandError(f"The snapshot has no record {record_id}.")
        if vote["item"] not in titles:
            records.append(_key_record(vote))
            changes.append("added vote")

    for item in [
        *content["issuePositions"],
        *records,
        *content["voiceEvidence"]["quotes"],
        content["voiceEvidence"]["example"],
        content["mayorAlignment"],
    ]:
        _relabel(item, changes)
    return content, changes, skipped


def _summary(changes: list[str]) -> str:
    counts = {change: changes.count(change) for change in dict.fromkeys(changes)}
    return ", ".join(f"{n} {change}{'s' if n > 1 else ''}" if n > 1 else change for change, n in counts.items())


class Command(BaseCommand):
    help = "Apply the verified M3 Memphis data corrections to a workspace imported from an earlier snapshot."

    def add_arguments(self, parser):
        parser.add_argument(
            "--workspace", default=DEFAULT_WORKSPACE, help=f"Workspace slug (default: {DEFAULT_WORKSPACE})."
        )
        parser.add_argument("--dry-run", action="store_true", help="Show what would change; nothing is saved.")

    def handle(self, *args, workspace, dry_run, **options):
        importer = ImportMemphis()
        workspace_id = importer._workspace_id(workspace)
        snapshot = {member["id"]: member for member in importer._load_fixture()}
        corrected = 0

        with transaction.atomic():
            dossiers = (
                Dossier.objects.filter(workspace_id=workspace_id, member__slug__in=snapshot)
                .select_related("member", "current_version")
                .order_by("member__slug")
            )
            for dossier in dossiers:
                slug = dossier.member.slug
                content, changes, skipped = correct_content(
                    DossierVersionSerializer(dossier.current_version).data, snapshot[slug]
                )
                for reason in skipped:
                    self.stdout.write(self.style.WARNING(f"  {slug}: left as is, {reason}"))
                if not changes:
                    continue
                if dossier.member.archived_at is not None:
                    self.stdout.write(self.style.WARNING(f"  {slug}: archived, not changed ({_summary(changes)})"))
                    continue
                serializer = DossierContentSerializer(data=content)
                if not serializer.is_valid():
                    raise CommandError(f"Nothing was saved. {slug}: {json.dumps(serializer.errors)}")
                services.save_dossier(
                    dossier=dossier,
                    user_id=IMPORT_USER_ID,
                    base_version_no=dossier.current_version.version_no,
                    member_data={},
                    content=serializer.validated_data,
                    change_note=CHANGE_NOTE.format(_summary(changes)),
                )
                corrected += 1
                self.stdout.write(f"  {slug}: {_summary(changes)}")

            officers = self._correct_officer_sources(workspace_id)
            if dry_run:
                transaction.set_rollback(True)

        verb = "would get" if dry_run else "got"
        self.stdout.write(self.style.SUCCESS(
            f"{'Dry run, nothing saved' if dry_run else 'Done'}: {corrected} dossiers {verb} a new Draft version, "
            f"{officers} officer term sources {'would be ' if dry_run else ''}updated, workspace {workspace}."
        ))

    def _correct_officer_sources(self, workspace_id: str) -> int:
        """Officer terms the earlier seed added keep their dates; only a superseded source is replaced."""
        updated = 0
        for slug, office, _title, start, _end, label, url in TERMS:
            terms = CouncilOfficer.objects.filter(
                workspace_id=workspace_id,
                member__slug=slug,
                office=office,
                start_date=start,
                source_label__in=SUPERSEDED_SOURCE_LABELS,
            )
            for term in terms:
                term.source_label, term.source_url = label, url
                term.save(update_fields=["source_label", "source_url", "updated_at"])
                updated += 1
                self.stdout.write(f"  officer {slug} ({office}): source updated")
        return updated
