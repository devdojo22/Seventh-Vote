"""Daily crawl, step 2b: read the items of each new regular meeting agenda into Document.items.

pdftotext -layout keeps the two columns apart: the committee and its chair on the left, the item on the right.

    17.           ORDINANCE To Establish A Strategic Large-Load Development And Digital Infrastructure
    Spinosa       District Program; ... up for T H I R D and F I N A L reading. Ordinance No. 5985 is
    Chairman,     sponsored by Councilman Spinosa. (Held from 10/6)
    Planning      ACTION REQUESTED: Take whatever action Council deems advisable

An agenda whose item numbers are not 1, 2, 3... is flagged for a person. Each copy is read once."""

import re
import unicodedata

from django.utils import timezone

from crawler.models import Document
from crawler.votes import SURNAMES, item_details, join, pages_of, unspace

# Not "9. This Resolution is sponsored by ...", the end of a line broken after "District 9.".
ITEM_START = re.compile(r"^(\s{0,8}\d{1,3})\.(\s+)(?!This\b)(\S.*)$")
ITEM_ALONE = re.compile(r"^\s{0,8}(\d{1,3})\.\s*$")  # a number alone, its title below
# A number typed with a comma or nothing: "34, RESOLUTION", "21,", "18    RESOLUTION". Not a date like "10, 2024".
TYPED_NUMBER = re.compile(r"^(\s{0,8}\d{1,3})(?:,(?=\s*$| +[A-Z]{2})| (?= +(?:RESOLUTION|ORDINANCE)\b))")
TITLE_START = re.compile(r"^\s*(?:A |AN )?(?:[A-Z]+ ){0,2}(?:RESOLUTION|ORDINANCE)\b")
# A line in capitals: "REGULAR AGENDA", "DIVISION OF FIRE SERVICES (None)".
HEADING = re.compile(r"^\s*([A-Z][A-Z0-9 &,'’/\-–.]{8,}?)\s*(\((?:None|NONE)\))?\s*$")
PAGE_FOOTER = re.compile(r"^\s*(Memphis City Council\s+\w+ \d{1,2}, \d{4}|\d{1,3})\s*$")
# One line of the member list at the top of the agenda: "Super District 9-1. Vice Chairman Chase Carlisle".
MEMBER_LINE = re.compile(r"^\s*((?:Super )?District [\d-]+)\.\s+(.+?)\s*$", re.MULTILINE)
OFFICE = re.compile(r"\b(Vice )?Chair(?:man|woman)\b")
COMMITTEE = re.compile(r"^(.+?)\s+(?:Chairman|Chairwoman),\s*(.+)$")
AMOUNT = re.compile(r"\$[\d,]+(?:\.\d{2})?")
DISTRICTS = re.compile(r"\b(All Council Districts|(?:Super )?Districts? \d[^.;]*)")


def clean(text: str) -> str:
    """Joins lines and fixes letters: "S E C O N D" -> "SECOND", "ﬁ" -> "fi", "Resolu�on" -> "Resolution"."""
    text = unicodedata.normalize("NFKC", join([text])).replace("�", "ti")
    return unspace(text)


def split_columns(line: str, column: int) -> tuple[str, str]:
    """(left column, item text). Cut at the wide gap near `column`, else at `column`, never inside a word."""
    gap = re.compile(r"\s{2,}|\s*$").search(line, max(0, column - 4))  # a wide gap, or the end of the line
    if gap and gap.start() <= column + 4:
        cut = gap.start()
    else:
        cut = column
        while 0 < cut < len(line) and line[cut - 1] not in " ,&" and not line[cut].isspace():
            cut -= 1
    return line[:cut].strip(), line[cut:].strip()


def agenda_lines(pages: list[str]) -> list[tuple[int, str]]:
    """(page, line) for each line, without page footers. Stops at "ACTION TAKEN BY COUNCIL", which is not items."""
    lines = []
    for page, text in enumerate(pages, start=1):
        for line in text.splitlines():
            if line.strip().startswith("ACTION TAKEN BY COUNCIL"):
                return lines
            if line.strip() and not PAGE_FOOTER.match(line):
                lines.append((page, TYPED_NUMBER.sub(r"\1.", line)))
    return lines


def read_items(pages: list[str]) -> list[dict]:
    """The agenda's items, in order (see details)."""
    lines = agenda_lines(pages)
    items, item, section, heading = [], None, "", ""
    for index, (page, line) in enumerate(lines):
        started = ITEM_START.match(line)
        if started or alone_above_title(lines, index):
            # Where the item's text starts; a number alone on its line has none beside it.
            column = len(started.group(1)) + 1 + len(started.group(2)) if started else 0
            item = {"number": int(line.strip().split(".")[0]), "page": page, "section": section, "heading": heading,
                    "column": column, "left": [], "right": [started.group(3)] if started else []}
            items.append(item)
            continue
        if ITEM_ALONE.match(line):
            item = None  # stacked numbers: the text below is not the item above's
            continue
        found = HEADING.match(line)
        if found and not re.search(r"[a-z]", line.replace("(None)", "")):
            heading = found.group(1).strip()
            if re.search(r"AGENDA|CONSENT|PRESENTATIONS|PUBLIC HEARING", heading):
                section = heading
            item = None  # a heading ends the item
            continue
        if item is not None:
            left, right = split_columns(line, item["column"])
            if left:
                item["left"].append(left)
            if right:
                item["right"].append(right)
    return [details(item) for item in items]


def alone_above_title(lines, index: int) -> bool:
    """A number alone with its title on the next line. Not stacked numbers ("12." / "13."): whose title is whose?"""
    if not ITEM_ALONE.match(lines[index][1]):
        return False
    before = lines[index - 1][1] if index else ""
    after = lines[index + 1][1] if index + 1 < len(lines) else ""
    return not ITEM_ALONE.match(before) and bool(TITLE_START.match(after))


def stacked_numbers(pages: list[str]) -> set[int]:
    """Numbers stacked in a column: seen, but not read."""
    lines = agenda_lines(pages)
    return {int(line.strip().rstrip(".")) for index, (_, line) in enumerate(lines)
            if ITEM_ALONE.match(line) and not alone_above_title(lines, index)}


def details(item: dict) -> dict:
    text = clean(" ".join(item["right"]))
    title, _, action = text.partition("ACTION REQUESTED:")
    title = title.strip()
    ordinance_no, reading, sponsors = item_details(title.upper())
    left = re.sub(r"(\s+(SNM|Consent))+$", "", clean(" ".join(item["left"]))).replace("Commitee", "Committee")
    committee = COMMITTEE.match(left)
    amount = AMOUNT.search(title)
    districts = DISTRICTS.search(title)
    return {
        "number": item["number"], "page": item["page"], "section": item["section"], "heading": item["heading"],
        "title": title, "action_requested": action.strip(),
        "committee": committee.group(2) if committee else "",
        "committee_chair": committee.group(1) if committee else "",
        "ordinance_no": ordinance_no, "reading": reading, "sponsors": sponsors,
        "amount": amount.group(0) if amount else "", "districts": districts.group(1).strip() if districts else "",
    }


AN_AGENDA = r"\magenda\M"  # the Agenda column also has other files, e.g. "MLG&W Consent Items"


def read_new_agendas(report=print) -> None:
    """Reads the agendas not read yet, oldest first, so each member list is compared with the one before."""
    new = (Document.objects.filter(kind=Document.Kind.AGENDA, title__iregex=AN_AGENDA, read_at=None)
           .exclude(file_hash="").order_by("date"))
    for document in new:
        read_agenda(document, report)


def read_agenda(document: Document, report=print) -> None:
    pages = pages_of(document, report)
    if pages is None:
        return
    items = read_items(pages)
    numbers = [item["number"] for item in items]
    problems = []
    # Items must be numbered 1, 2, 3...: a gap is a missed item, a repeat a misread page. Stacked numbers count as
    # seen. A file with no items and no member list is not an agenda (e.g. a press release).
    seen = sorted(set(numbers) | stacked_numbers(pages))
    in_order = bool(numbers) and numbers == sorted(set(numbers)) and seen == list(range(seen[0], seen[-1] + 1))
    if not in_order and (numbers or member_list(pages)):
        problems.append(f"The agenda's item numbers are not 1, 2, 3...: {numbers}")
    change = member_list_change(document, pages)
    if change:
        problems.append(change)
    document.items = items if len(set(numbers)) == len(numbers) else []
    document.problem, document.read_at = "\n".join(problems), timezone.now()
    document.save()
    report(f"Read {document}: {len(document.items)} items" + (f". Problem: {problems[0]}" if problems else ""))


def member_list(pages: list[str]) -> list[str]:
    """Who sits in each seat, from the top of the agenda: "District 4: Swearengen-Washington, Chair". Surnames only:
    OCR misreads first names ("Pear] Eva")."""
    seats = []
    for seat, person in MEMBER_LINE.findall("\n".join(pages[:3])):
        words = [word for word in person.replace(",", " ").split() if word.rstrip(".") not in ("Jr", "Sr")]
        if not words or not all(word[0].isupper() for word in words):
            continue  # item text, e.g. "District 8. This Resolution is sponsored by ..."
        office = OFFICE.search(person)
        seats.append(f"{seat}: {words[-1]}" + (f", {office.group(1) or ''}Chair" if office else ""))
    return seats


def member_list_change(document: Document, pages: list[str]) -> str:
    """How the member list differs from the last agenda's, for a person to check. The crawler changes nothing."""
    previous = (Document.objects.filter(kind=Document.Kind.AGENDA, title__iregex=AN_AGENDA, date__lt=document.date,
                                        read_at__isnull=False).order_by("-date").first())
    now, before = member_list(pages), member_list(previous.pages()) if previous else []
    if not now or not before or now == before:
        return ""
    changes = [f"now: {line}" for line in now if line not in before]
    changes += [f"before: {line}" for line in before if line not in now]
    return f"The member list changed since {previous.date}: " + "; ".join(changes)


def as_agenda(item: dict) -> dict:
    """The item as the Session form takes it. Only what the agenda says; the ask and category are the team's."""
    context = {}
    if item["heading"]:
        context["actionType"] = item["heading"].capitalize()[:200]  # "General ordinances - third and final reading"
    if item["committee"]:
        context["committee"] = item["committee"]
        context["committeeChair"] = item["committee_chair"]
    if item["districts"] == "All Council Districts":
        context["districtImpact"] = "citywide"
    description = item["title"]
    if item["action_requested"]:
        description += f"\n\nAction requested: {item['action_requested']}"
    return {
        "title": item["title"].split(". ")[0][:300],
        "description": description[:20000],
        "sponsors": [name for name in item["sponsors"] if name in SURNAMES.values()],  # council members only
        "context": context,
    }
