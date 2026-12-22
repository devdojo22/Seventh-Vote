"""Make test cases for evaluate_predictions: for each agenda item with a split vote, a case file (the item) and an
actual-vote file (how each member voted).

    python manage.py make_test_cases --out /data/test-cases [--verified]

Only split votes: on a unanimous one, "yes for everyone" is always right. An item is matched to its vote by date and
number, and the titles must agree. Votes are "verified": false unless --verified is given."""

import json
import re
from pathlib import Path

from django.core.management.base import BaseCommand

from council.models import Dossier
from crawler.agendas import as_agenda
from crawler.dossiers import roll_calls
from crawler.models import Document
from crawler.votes import SURNAMES

ONE_ITEM = re.compile(r"^Item #(\d+)\. ")  # a one-item vote: "Item #39. Result: ..."


def words(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


class Command(BaseCommand):
    help = "Make prediction test cases from split votes on agenda items the crawler has read."

    def add_arguments(self, parser):
        parser.add_argument("--out", required=True, help="Folder for the case and actual-vote files.")
        parser.add_argument("--verified", action="store_true",
                            help="Mark the actual votes verified, so evaluate_predictions scores them.")

    def handle(self, *args, out, verified, **options):
        folder = Path(out)
        (folder / "cases").mkdir(parents=True, exist_ok=True)
        (folder / "actual").mkdir(parents=True, exist_ok=True)
        items = [(agenda.date, item) for agenda in Document.objects.filter(kind=Document.Kind.AGENDA).order_by("date")
                 for item in agenda.items]
        by_item = {}
        dossiers = Dossier.objects.filter(member__slug__in=SURNAMES, member__archived_at__isnull=True)
        for (day, title, description), call in roll_calls(dossiers).items():
            one_item = ONE_ITEM.match(description)
            if one_item and not title.startswith(("Amendment: ", "Motion to hold: ")):
                by_item.setdefault((day, int(one_item.group(1))), []).append((title, call))

        made = yes_right = members = 0
        for day, item in items:
            matches = by_item.get((day, item["number"]), [])
            # One vote on this item, and the titles start the same.
            if len(matches) != 1 or words(matches[0][0])[:40] != words(item["title"])[:40]:
                continue
            actual = matches[0][1]["casts"]
            if not any(cast in ("no", "abstain") for cast in actual.values()):
                continue  # not split
            case_id = f"memphis-{day}-item-{item['number']}"
            case = {
                "caseId": case_id, "meetingDate": str(day), "cutoff": str(day), "agenda": as_agenda(item),
                "excludeTerms": [term for term in (item["ordinance_no"], f"{day:%B} {day.day}, {day.year}") if term],
            }
            source = {"name": f"Memphis City Council minutes, {day:%B} {day.day}, {day.year}, item #{item['number']} "
                              "(read by the crawler; the roll call passed every check)",
                      "url": matches[0][1]["source_url"]}
            (folder / "cases" / f"{case_id}.json").write_text(json.dumps(case, indent=2))
            (folder / "actual" / f"{case_id}.json").write_text(json.dumps(
                {"caseId": case_id, "verified": verified, "source": source, "votes": actual}, indent=2))
            made += 1
            members += len(actual)
            yes_right += sum(1 for cast in actual.values() if cast == "yes")

        self.stdout.write(f"{made} test cases in {folder}.")
        if members:
            self.stdout.write(f"For comparison, guessing yes for everyone would get {yes_right} of {members} member "
                              f"votes right ({yes_right / members:.0%}).")
