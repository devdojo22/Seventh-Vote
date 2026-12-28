"""Daily crawl, step 2 (after votes.py): put the votes read from new minutes into the members' dossiers.

Which votes: split votes (someone voted no or abstained) and unanimous final votes on ordinances. Never consent
agendas, minutes approvals, honorary resolutions or unanimous holds. Absent or "did not vote": no record.

The crawler never approves. It saves a draft, and while that draft is open it adds new votes to it; a person
approves it. A vote already in the dossier, from the crawler or a person, is not added again (already_in). A dossier
with a person's draft or a version in review is left alone and tried again next run."""

import re
import uuid
from datetime import date

from django.db.models import QuerySet
from django.utils import timezone

from council.models import Dossier, DossierVersion, KeyRecord, ReviewStatus
from council.services import save_dossier
from council.simulation_version import simulation_version, simulation_versions
from crawler.download import START
from crawler.models import Document
from crawler.votes import AMENDMENT, HOLD, MAIN, SURNAMES, RollCall, item_details, read_minutes

CRAWLER_USER_ID = uuid.UUID("00000000-0000-4000-8000-00000000c0de")  # the crawler's drafts are saved under it
ROLL_CALL = "Roll call: "  # in the description of every record the crawler adds, and only there
HONORARY = re.compile(r"HONOR|RECOGNI[ZS]|COMMEND|CONGRATULAT|MEMORIAL")
VOTED = ("yes", "no", "abstain")


def add_new_votes(report=print) -> None:
    """Reads the minutes not read yet and adds their votes. A copy is marked read once all its votes are in."""
    read, calls = [], []
    for document in Document.objects.filter(kind=Document.Kind.MINUTES, read_at=None).exclude(file_hash="") \
            .order_by("date"):
        found = read_minutes(document, report)
        if found is not None:
            read.append(document.pk)
            calls += found
    if add_votes(calls, report):
        Document.objects.filter(pk__in=read).update(read_at=timezone.now())


def add_votes(calls: list[RollCall], report=print) -> bool:
    """Adds the votes worth adding to each member's dossier. False if one had to wait for a person's version."""
    calls = [call for call in calls if worth_adding(call)]
    dossiers = Dossier.objects.filter(member__slug__in=SURNAMES, member__archived_at__isnull=True) \
        .select_related("member", "current_version")
    return all([add_to_dossier(dossier, calls, report) for dossier in dossiers])  # a list: every dossier is tried


def add_to_dossier(dossier: Dossier, calls: list[RollCall], report) -> bool:
    slug, current = dossier.member.slug, dossier.current_version
    own_draft = current.status == ReviewStatus.DRAFT and current.created_by == CRAWLER_USER_ID
    content = content_of(current if own_draft else simulation_version(dossier).version)
    added = 0
    for call in calls:
        if call.casts.get(slug, ("none", ""))[0] in VOTED and not already_in(call, content["key_records"], slug):
            content["key_records"].append(as_record(call, slug))
            added += 1
    if not added:
        return True
    if current.status != ReviewStatus.APPROVED and not own_draft:
        report(f"{slug}: {added} new votes wait: version v{current.version_no} ({current.status}) is open.")
        return False

    note = (f"{current.change_note} Then {added} more." if own_draft else
            f"Added by the crawler from the council minutes: {added} votes, for a person to check and approve.")
    version = save_dossier(dossier=dossier, user_id=CRAWLER_USER_ID, base_version_no=current.version_no,
                           member_data={}, content=content, change_note=note).current_version
    report(f"{slug}: v{version.version_no}, a draft for a person to approve: {added} new votes.")
    return True


# --- Which votes, and how they are written ---

def worth_adding(call: RollCall) -> bool:
    motion = call.motion
    if motion.kind not in (MAIN, AMENDMENT, HOLD):
        return False  # consent agenda, minutes approval, other procedure
    if {cast for cast, _ in call.casts.values()} & {"no", "abstain"}:
        return True  # split
    if HONORARY.search(motion.title):
        return False
    return motion.kind == MAIN and item_details(motion.title)[1] == "third"  # unanimous: final votes on laws only


def title_of(call: RollCall) -> str:
    prefix = {AMENDMENT: "Amendment: ", HOLD: "Motion to hold: "}.get(call.motion.kind, "")
    return (prefix + (call.motion.title or "Untitled item"))[:1000]


def record_type_of(call: RollCall) -> str:
    return "procedural_vote" if call.motion.kind == HOLD else "vote"


def item_of(call: RollCall) -> str:
    """ "Item #39", or "Special Item #4" (no agenda number; the minutes name it before the motion)."""
    if call.motion.item_numbers:
        return "Item " + ", ".join(f"#{number}" for number in call.motion.item_numbers)
    special = re.search(r"Special Item #?\s*(\d+)", call.motion.context, re.IGNORECASE)
    return f"Special Item #{special.group(1)}" if special else ""


def describe(call: RollCall) -> str:
    """E.g. "Item #34. Result: APPROVED. Roll call: 8 yes, 3 no (Carlisle, Cooper-Sutton, Walker)." """
    tally = {cast: sorted(SURNAMES[slug] for slug, (voted, _) in call.casts.items() if voted == cast) for cast in VOTED}
    counts = [f"{len(tally['yes'])} yes"]
    counts += [f"{len(tally[cast])} {cast} ({', '.join(tally[cast])})" for cast in ("no", "abstain") if tally[cast]]
    item = item_of(call)
    item = f"{item}. " if item else ""
    return f"{item}Result: {call.motion.result or 'not recorded'}. {ROLL_CALL}{', '.join(counts)}."


def as_record(call: RollCall, slug: str) -> dict:
    day = call.day
    return {
        "title": title_of(call),
        "record_type": record_type_of(call),
        "outcome": call.casts[slug][0],
        "description": describe(call),
        "source_name": f"Memphis City Council minutes, {day:%B} {day.day}, {day.year}",
        "source_url": call.url,
        "date": day,
        "date_precision": "day",
    }


def already_in(call: RollCall, records: list[dict], slug: str) -> bool:
    """Whether the dossier has this vote: the crawler's own copy (same title and description), or a person's record
    on the same date and of the same kind that names the same item or ordinance, or is the same vote in other words.
    A person's record always wins."""
    title, description = title_of(call), describe(call)
    ordinance, items = item_details(call.motion.title)[0], items_named(item_of(call))
    for record in records:
        if record["date"] != call.day:
            continue
        if ROLL_CALL in record["description"]:
            if (record["title"], record["description"]) == (title, description):
                return True
        elif record["record_type"] == record_type_of(call):
            text = f"{record['title']} {record['description']}"
            # "Ordinance 5,953" names Ord. 5953.
            if (ordinance and re.search(rf"\b{ordinance}\b", text.replace(",", ""))) or items & items_named(text):
                return True
            if record["outcome"] == call.casts[slug][0] and same_vote(text, title, description):
                return True
    return False


def items_named(text: str) -> set[str]:
    """ "(item 39) ... Special Item #4" -> {"39", "special 4"}; "Item #2, #3" -> {"2", "3"}."""
    named = set()
    for special, numbers in re.findall(r"\b(special )?items? *((?:(?:#|no\. *)?\d+\b,? *(?:and +)?)+)", text.lower()):
        named |= {special + number for number in re.findall(r"\d+", numbers)}
    return named


def content_of(version: DossierVersion) -> dict:
    """A version as save_dossier takes it: every field, records and quotes with their lineage ids."""
    content = fields_of(version, {"id", "dossier", "version_no", "status", "change_note", "created_by", "created_at"})
    content["key_records"] = [fields_of(r, {"id", "version", "position"}) for r in version.key_records.all()]
    content["quotes"] = [fields_of(q, {"id", "version", "position"}) for q in version.quotes.all()]
    return content


def fields_of(row, skip: set) -> dict:
    return {f.name: getattr(row, f.name) for f in row._meta.concrete_fields if f.name not in skip}


# --- Reading them back: vote numbers and test cases ---

def roll_calls(dossiers: QuerySet) -> dict[tuple[date, str, str], dict]:
    """The crawler's roll calls in the approved versions: {(date, title, description): {"casts", "source_url"}}.
    Three queries however many members."""
    slugs = {chosen.version.pk: chosen.dossier.member.slug for chosen in simulation_versions(dossiers)}
    member_order = {version_id: index for index, version_id in enumerate(slugs)}
    records = KeyRecord.objects.filter(version_id__in=slugs, description__contains=ROLL_CALL)
    calls = {}
    # Member by member, each in position order (sorted() keeps the query's position order within a member).
    for record in sorted(records, key=lambda record: member_order[record.version_id]):
        call = calls.setdefault((record.date, record.title, record.description),
                                {"casts": {}, "source_url": record.source_url})
        call["casts"][slugs[record.version_id]] = record.outcome
    return calls


def agreement(split: list[dict], slug: str) -> list[dict]:
    """How often the member voted like each colleague on these split roll calls, most often first."""
    rows = []
    for other in sorted(set(SURNAMES) - {slug}):
        both = [casts for casts in split if slug in casts and other in casts]
        if both:
            same = sum(1 for casts in both if casts[other] == casts[slug])
            rows.append({"member": other, "agreed": same, "of": len(both), "share": round(same / len(both), 2)})
    return sorted(rows, key=lambda row: -row["share"])


def voting_habits(workspace_id, before: date | None = None) -> dict[str, str]:
    """{slug: one line for the AI on how the member votes when the council divides (some yes, some no)}, e.g. "On 45
    roll calls since January 2024 ..., voted no on 20 (44%); voted the same way most often as Warren (85%)".
    Only roll calls before `before` when given (an evaluation sees only the past)."""
    calls = roll_calls(Dossier.objects.filter(workspace_id=workspace_id, member__archived_at__isnull=True))
    divided = [call["casts"] for (day, _, _), call in calls.items()
               if {"yes", "no"} <= set(call["casts"].values()) and (before is None or day < before)]
    habits = {}
    for slug in SURNAMES:
        mine = [casts[slug] for casts in divided if slug in casts]
        if mine:
            no = mine.count("no")
            alike = " and ".join(f"{SURNAMES[row['member']]} ({row['share']:.0%})"
                                 for row in agreement(divided, slug)[:2] if row["share"] >= 0.5)
            habit = (f"On {len(mine)} roll calls since {START:%B %Y} where the council divided (some yes, some no), "
                     f"voted no on {no} ({no / len(mine):.0%})")
            if alike:
                habit += f"; voted the same way most often as {alike}"
            habits[slug] = habit + "."
    return habits


# --- One vote twice: from a person and from the crawler ---

# Words that don't tell items apart.
FILLER = frozenset("""resolution ordinance amend amended amending amendment council councilman councilwoman chairman
memphis city reading third final second first with that this from into item items approved approve approving passed
failed tennessee shelby county code chapter section related vote voted votes sponsored sponsor minutes which same
night motion motioned seconded ayes nays only lone their there were also under over about after before other""".split())

NAMES = frozenset(part for slug in SURNAMES for part in slug.split("-"))  # members' names: who voted, not on what


def same_vote(entered: str, title: str, description: str) -> bool:
    """Whether a person's record is this roll call in other words: 3 words in common, or 1 and the same tally
    ("failed 4-9" and "4 yes, 9 no"). Never if the person names another ordinance."""
    named = ordinances_in(entered)
    if named and item_details(title)[0] not in named:
        return False
    shared = stems(entered) & stems(title)
    return len(shared) >= 3 or (bool(shared) and tally_of(description) in tallies_in(entered))


def stems(text: str) -> set[str]:
    """Words that tell items apart, cut to 5 letters: "properties" and "property" are both "prope"."""
    return {word[:5] for word in re.findall(r"[a-z]{4,}", text.lower()) if word not in FILLER and word not in NAMES}


def ordinances_in(text: str) -> set[str]:
    """ "Ord. 5953" or "Ordinance 5,953" -> {"5953"}."""
    return {number.replace(",", "")
            for number in re.findall(r"\bord(?:inance)?\.?\s*(?:no\.?\s*)?(\d{1,2},?\d{3})\b", text, re.IGNORECASE)}


def likely_duplicates(dossiers: QuerySet) -> list[tuple[str, KeyRecord, KeyRecord]]:
    """(slug, person's record, crawler's record) for votes a person entered after the crawler added them."""
    found = []
    for dossier in dossiers.select_related("member"):
        records = list(simulation_version(dossier).version.key_records.all())
        crawled = [record for record in records if ROLL_CALL in record.description]
        for record in records:
            if ROLL_CALL in record.description:
                continue
            for vote in crawled:
                if ((vote.date, vote.record_type, vote.outcome) == (record.date, record.record_type, record.outcome)
                        and same_vote(f"{record.title} {record.description}", vote.title, vote.description)):
                    found.append((dossier.member.slug, record, vote))
    return found


def tally_of(description: str) -> tuple[int, int]:
    """ "Roll call: 4 yes, 9 no (...)" -> (4, 9)."""
    yes, no = re.search(r"(\d+) yes", description), re.search(r"(\d+) no\b", description)
    return int(yes.group(1)) if yes else 0, int(no.group(1)) if no else 0


def tallies_in(text: str) -> set[tuple[int, int]]:
    """ "failed 4-9" -> {(4, 9)}. Numbers above the seat count are not tallies ("pp. 8302-8303")."""
    seats = len(SURNAMES)
    return {(int(yes), int(no)) for yes, no in re.findall(r"\b(\d{1,2}) *[-–] *(\d{1,2})\b", text)
            if int(yes) <= seats and int(no) <= seats}
