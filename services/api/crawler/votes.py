"""Daily crawl, step 2: read the votes in each new copy of the minutes (dossiers.py adds them to the dossiers).

1. The text of each PDF page: pdftotext, or OCR (tesseract) for a scanned page.
2. The motions and roll calls in it (read_motions). Real examples are in tests/test_votes.py:

    25. JOINT ORDINANCE AMENDING THE 2021 MEMPHIS AND SHELBY COUNTY BUILDING CODE ...
    MOTION:   Swearengen-Washington
    SECOND:   Warren
    AYES:     Carlisle, Easter-Thomas, Ford, ..., and Chairman Canale.
    RECUSED:  White
              Cooper-Sutton and Walker did not cast a vote.
    APPROVED

3. Each roll call is checked against who was in office that day (check_motion). One that fails is flagged for a
   person (Document.problem). A name or an item is never guessed."""

import re
import subprocess
import tempfile
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path

from django.conf import settings

from crawler.models import Document


# --- Who sat on the council when ---
# The minutes use surnames: "Ford" is Edmund Ford, Sr., "Canale" is J. Ford Canale. When a member leaves or joins,
# add an end date or a new row.

TERM_START = date(2024, 1, 1)
SEATS = [  # (dossier slug, surname, in office from, until)
    ("rhonda-logan", "Logan", TERM_START, None),
    ("jerri-green", "Green", TERM_START, None),
    ("pearl-eva-walker", "Walker", TERM_START, None),
    ("jana-swearengen-washington", "Swearengen-Washington", TERM_START, None),
    ("philip-spinosa", "Spinosa", TERM_START, None),
    ("edmund-ford-sr", "Ford", TERM_START, None),
    ("michalyn-easter-thomas", "Easter-Thomas", TERM_START, None),
    ("jb-smiley-jr", "Smiley", TERM_START, None),
    ("janika-white", "White", TERM_START, None),
    ("yolanda-cooper-sutton", "Cooper-Sutton", TERM_START, None),
    ("chase-carlisle", "Carlisle", TERM_START, None),
    ("j-ford-canale", "Canale", TERM_START, None),
    ("jeff-warren", "Warren", TERM_START, None),
]
SURNAMES = {slug: surname for slug, surname, _, _ in SEATS}


def seats_on(day: date) -> dict[str, str]:
    """{surname: slug} of everyone in office that day."""
    return {surname: slug for slug, surname, since, until in SEATS if since <= day and (until is None or day <= until)}


# --- 1. The PDF's text ---

def _run(command: list[str]) -> str:
    return subprocess.run(command, capture_output=True, check=True, timeout=300, text=True).stdout


def read_scanned_page(pdf: Path, page_number: int) -> str:
    """OCR of one page (from 1)."""
    with tempfile.TemporaryDirectory() as folder:
        image = Path(folder) / "page"
        _run(["pdftoppm", "-r", "300", "-gray", "-png", "-singlefile",
              "-f", str(page_number), "-l", str(page_number), str(pdf), str(image)])
        # --psm 4 keeps "AYES:" and its names on one line. The form feed is our page separator, so it goes.
        return _run(["tesseract", f"{image}.png", "-", "--psm", "4"]).replace("\f", "")


def read_pdf(pdf: Path) -> list[str]:
    """The text of each page. A page with under 200 characters is a scan, read with OCR."""
    pages = _run(["pdftotext", "-layout", "-enc", "UTF-8", str(pdf), "-"]).split("\f")
    if pages and not pages[-1].strip():
        pages.pop()  # the form feed after the last page
    return [text if len(text.strip()) >= 200 else read_scanned_page(pdf, number)
            for number, text in enumerate(pages, start=1)]


READ_ERRORS = (subprocess.CalledProcessError, subprocess.TimeoutExpired, FileNotFoundError)


def pages_of(document: Document, report=print) -> list[str] | None:
    """The document's pages, read from the PDF once and kept in document.text. None if unreadable: tried next run."""
    if not document.text:
        try:
            pages = read_pdf(Path(settings.SOURCE_FILES_DIR) / f"{document.file_hash}.pdf")
        except READ_ERRORS as error:
            report(f"Couldn't read {document}: {type(error).__name__}")
            return None
        document.text = "\f".join(pages)
    return document.pages()


# --- 2. Motions and roll calls in the text ---

MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December"
# Each page's printed number and date, dropped. OCR can misread the number ("S092" for 8092): 3-5 letters and digits,
# 2+ of them digits, alone on a line.
PAGE_NUMBER = re.compile(r"^\s*(?=[0-9A-Za-z]{3,5}\s*$)(?=(?:.*\d){2})\S+\s*$")
PAGE_DATE = re.compile(rf"^\s*({MONTHS}) \d{{1,2}}, \d{{4}}\s*$")

# Not "9. This ...", the end of a line broken after "Super District 9.".
ITEM_START = re.compile(r"^\s{0,8}(\d{1,3})\.\s+(?!This\b|THIS\b)([A-Z(].*)$")
ITEM_ALONE = re.compile(r"^\s{0,8}(\d{1,3})\.\s*$")  # a number alone, its title below (_item_start)
TITLE_START = re.compile(r"^(?:A |AN )?(?:[A-Z]+ ){0,2}(?:RESOLUTION|ORDINANCE)\b")
# "CONSENT AGENDA – Items #7 - #11 were acted upon ...", with a hyphen or a long dash.
CONSENT_START = re.compile(r"CONSENT AGENDA\s*[-–—]\s*ITEMS?\s*(#.*?)\s*(?:may be|were|was) acted upon",
                           re.IGNORECASE)
# "(Special Item #2 – Councilman Spinosa's amendment to the operating budget.)": a vote of its own.
SPECIAL_ITEM = re.compile(r"\(\s*Special Item #\s*\d+\s*[-–—]?\s*([^)]+)\)", re.IGNORECASE)
ROLL_CALL_CONSENT = re.compile(r"ROLL CALL .*CONSENT", re.IGNORECASE)
# "MOTION:", "SECOND:", "AYES:", "NAYS:", "RECUSED:" (once "RECUSSED:"), "ABSTAIN:", "Did not vote:", "Was absent:".
VOTE_LINE = re.compile(
    r"^\s*((?:MAIN )?MOTION|SECOND|AYES?|NAYS?|RECUS+ED|ABSTAIN(?:ED)?|DID NOT VOTE|(?:WAS |WERE )?ABSENT)"
    r"\s*:\s*(.*)$",
    re.IGNORECASE,
)


def _label(found: re.Match) -> str:
    """ "MAIN MOTION" is a motion; "RECUSSED" is a typo."""
    return found.group(1).upper().replace("MAIN MOTION", "MOTION").replace("RECUSSED", "RECUSED")


NOT_VOTING = re.compile(
    r"^(.*?)\s+(did not cast a vote|did not cast a note|did not vote|was absent|were absent)\.?\s*$", re.IGNORECASE
)
# Text before a motion that looks like an item whose number OCR lost ("18. 19." alone, or "RESOLUTION ..." with no
# number). Not "THIS RESOLUTION IS SPONSORED..." or "ORDINANCE NO. 5918".
LOST_ITEM = re.compile(r"^(?:\d{1,3}\.(?:\s|$)|(?!THIS )(?:[A-Z]+ ){0,2}(?:RESOLUTION|ORDINANCE)\b(?! NO\b))")
# A title after a misread number: "Al. A RESOLUTION to amend ..." for "41.".
LOST_TITLE = re.compile(r"^\S{1,3}\.\s+(?:A |AN )?(?:[A-Z]+ ){0,2}(?:RESOLUTION|ORDINANCE)\b")
RESULT = re.compile(r"^\s*(APPROVED|ADOPTED|FAILED|DENIED|WITHDRAWN|HELD|Held|RECEIVED|REJECTED|FILED)\b.*$")

# How each list or sentence in a roll call counts: (cast, note).
CASTS = {
    "aye": ("yes", ""),
    "ayes": ("yes", ""),
    "nay": ("no", ""),
    "nays": ("no", ""),
    "recused": ("abstain", "recused"),
    "abstain": ("abstain", ""),
    "abstained": ("abstain", ""),
    "did not vote": ("none", "did not vote"),
    "did not cast a vote": ("none", "did not vote"),
    "did not cast a note": ("none", "did not vote"),  # a typo in the Aug 5, 2025 minutes
    "absent": ("none", "absent"),
    "was absent": ("none", "absent"),
    "were absent": ("none", "absent"),
}

# Motion kinds. Only MAIN and AMENDMENT votes show a member's position on an item.
MAIN = "main"
AMENDMENT = "amendment"
HOLD = "hold"
CONSENT = "consent"
MINUTES_APPROVAL = "minutes_approval"
OTHER_PROCEDURE = "other_procedure"


@dataclass
class Item:
    number: int
    title: str
    page: int


@dataclass
class Motion:
    order: int  # its place in the minutes, from 1
    page: int  # the PDF page its roll call starts on, from 1
    kind: str
    item_numbers: list[int]
    title: str  # the item's title ("" for minutes approvals)
    context: str  # the text between the item and the motion, e.g. "(Special Item #1 - ...)"
    moved_by: str = ""
    seconded_by: str = ""
    casts: list[tuple[str, str, str]] = field(default_factory=list)  # (name as written, cast, note)
    result: str = ""


@dataclass
class RollCall:
    """A motion whose roll call passed every check."""
    day: date
    motion: Motion
    casts: dict[str, tuple[str, str]]  # {member slug: (cast, note)}
    url: str  # the minutes, at the roll call's page


def clean_lines(pages: list[str]) -> list[tuple[int, str]]:
    """(page, line) for every line, without page numbers, page dates and bold marks ("**APPROVED**")."""
    lines = []
    for page, text in enumerate(pages, start=1):
        lines.append((page, ""))  # a page break ends a paragraph, unless a list is unfinished
        lines.extend(
            (page, line.rstrip().replace("**", ""))
            for line in text.splitlines()
            if not (PAGE_NUMBER.match(line) or PAGE_DATE.match(line))
        )
    return lines


def unspace(text: str) -> str:
    """ "T H I R D AND F I N A L" -> "THIRD AND FINAL"."""
    return re.sub(r"\b(?:[A-Z] ){2,}[A-Z]\b", lambda match: match.group(0).replace(" ", ""), text)


def join(parts: list[str]) -> str:
    """Lines as one line. "Swearengen-" / "Washington" -> "Swearengen-Washington"."""
    text = " ".join(part.strip() for part in parts)
    return re.sub(r"(\w)-\s+(\w)", r"\1-\2", " ".join(text.split()))


def split_names(text: str) -> list[str]:
    """ "Carlisle, Ford, Sr., and Chairman Canale." -> ["Carlisle", "Ford", "Canale"]."""
    text = re.sub(r",?\s+(Sr|Jr)\.", "", text.strip().rstrip("."))
    text = re.sub(r"\b(Vice Chairman|Vice Chairwoman|Chairman|Chairwoman|Councilman|Councilwoman|Dr\.)\s+", "", text)
    return [part.strip() for part in re.split(r",|&|\band\b", text, flags=re.IGNORECASE) if part.strip()]


def item_numbers(text: str) -> list[int]:
    """ "#7 - #12, and #39" -> [7, 8, 9, 10, 11, 12, 39]."""
    numbers = []
    for start, end in re.findall(r"#\s*(\d+)(?:\s*-\s*#?\s*(\d+))?", text):
        numbers.extend(range(int(start), int(end or start) + 1))
    return numbers


def motion_kind(context: str, in_consent: bool) -> str:
    lowered = context.lower()
    if in_consent and ROLL_CALL_CONSENT.search(context):
        return CONSENT
    # "Approval of the Minutes ...", "moved that the minutes ... be approved". Not "(REQUEST FOR SAME NIGHT MINUTES)".
    if re.search(r"approval of (?:the )?(?:same night )?minutes|moved that the minutes", lowered):
        return MINUTES_APPROVAL
    if re.search(r"\bhold\b|\bto be held\b", lowered):
        return HOLD
    if re.search(r"\bamend", lowered):
        return AMENDMENT
    if re.search(r"reconsider|suspend the rules|\btable\b|adjourn", lowered):
        return OTHER_PROCEDURE
    return MAIN


NOT_VOTING_LINES = "NOT VOTING"  # lines such as "Ford and Smiley did not cast a vote."


def _unfinished(current: list) -> bool:
    """A list ending in ",", "-", "and" or a title goes on next line. A "did not vote" sentence goes on to its "."."""
    label, parts = current
    text = join(parts)
    if label == NOT_VOTING_LINES:
        return not text.endswith(".")
    return not text or text.endswith((",", "-", " and", "Chairman", "Chairwoman"))


NOT_VOTING_WORDS = re.compile(r"did not cast|did not vote|\babsent\b", re.IGNORECASE)


def _goes_on_with_names(current: list, line: str) -> bool:
    """A list without its "." goes on over a line of names only."""
    return not join(current[1]).endswith(".") \
        and all(word[0].isupper() or word in ("and", "&") for word in line.split())


def _roll_call_goes_on(lines, index: int) -> bool:
    """After a blank line: does the roll call go on? Yes for SECOND:, AYES: or "did not vote"; a new MOTION: is not."""
    for _, line in lines[index:]:
        if line.strip():
            found = VOTE_LINE.match(line)
            if found:
                return _label(found) != "MOTION"
            return bool(NOT_VOTING_WORDS.search(line))
    return False


def _read_roll_call(lines, start, motion: Motion) -> int:
    """Reads MOTION / SECOND / AYES / ... from lines[start] into motion. Returns the index after the roll call."""
    current = None  # [label, text parts]
    lists = []
    index = start
    while index < len(lines):
        _, line = lines[index]
        found = VOTE_LINE.match(line)
        if not line.strip():
            if current and (_unfinished(current) or _roll_call_goes_on(lines, index)):
                index += 1
                continue  # a page break, or a blank line inside the roll call
            break
        if found and current is not None and _label(found) == "MOTION":
            break  # the next motion
        next_line = lines[index + 1][1] if index + 1 < len(lines) else ""
        if found:
            current = [_label(found), [found.group(2)]]
            lists.append(current)
        elif current is None or RESULT.match(line) or ITEM_START.match(line):
            break  # the result or the next item
        elif current[0] != NOT_VOTING_LINES and NOT_VOTING.match(line.strip()):
            # A whole "... did not cast a vote." sentence, even under a list ending in a stray comma.
            current = [NOT_VOTING_LINES, [line]]
            lists.append(current)
        elif _unfinished(current) or (current[0].lower() in CASTS and _goes_on_with_names(current, line)):
            current[1].append(line)
        elif NOT_VOTING_WORDS.search(f"{line} {next_line}") or line.rstrip().endswith(","):
            # "Ford and Smiley did not cast a vote.", maybe over two lines ("... Smiley did" / "not cast a vote.").
            current = [NOT_VOTING_LINES, [line]]
            lists.append(current)
        else:
            break
        index += 1

    for label, parts in lists:
        text = join(parts)
        if label == "MOTION":
            motion.moved_by = text
        elif label == "SECOND":
            motion.seconded_by = text
        elif label != NOT_VOTING_LINES:
            cast, note = CASTS[label.lower()]
            motion.casts.extend((name, cast, note) for name in split_names(text))
        else:
            for sentence in re.split(r"(?<=\.)\s+", text):
                not_voting = NOT_VOTING.match(sentence)
                if not_voting:
                    cast, note = CASTS[not_voting.group(2).lower()]
                    motion.casts.extend((name, cast, note) for name in split_names(not_voting.group(1)))
                elif sentence.strip():
                    # Kept as written, so the check flags it instead of skipping it.
                    motion.casts.append((sentence.strip(), "", "unreadable"))
    return index


def count_motion_lines(pages: list[str]) -> int:
    """How many MOTION: lines the text has: one motion must be read for each."""
    return sum(1 for _, line in clean_lines(pages) if (found := VOTE_LINE.match(line)) and _label(found) == "MOTION")


def _title_goes_on(lines, index: int) -> bool:
    """After a blank line in a title: is the next line more of it (all capitals, and nothing else)?"""
    for _, line in lines[index:]:
        text = line.strip()
        if text:
            if RESULT.match(line) or ITEM_START.match(line) or VOTE_LINE.match(line):
                return False
            if CONSENT_START.search(text) or ROLL_CALL_CONSENT.search(text):
                return False
            letters = [character for character in text if character.isalpha()]
            return bool(letters) and all(character.isupper() for character in letters)
    return False


def _item_start(lines, index: int) -> tuple[int, str, int] | None:
    """(number, first title line, index after it) if lines[index] starts an item: "25. RESOLUTION ...", or "8." alone
    above the title, maybe with the sponsor and committee between. None if whose title is whose is not clear."""
    started = ITEM_START.match(lines[index][1])
    if started:
        return int(started.group(1)), started.group(2), index + 1
    alone = ITEM_ALONE.match(lines[index][1])
    before = next((line for _, line in reversed(lines[:index]) if line.strip()), "")
    if not alone or ITEM_ALONE.match(before):
        return None
    headings = 0
    for ahead in range(index + 1, min(len(lines), index + 12)):
        text = lines[ahead][1].strip()
        if not text:
            continue
        if TITLE_START.match(text):
            return int(alone.group(1)), text, ahead + 1
        if headings == 6 or len(text) > 40 or re.match(r"\d", text) or VOTE_LINE.match(text) or RESULT.match(text):
            return None
        headings += 1  # the sponsor's name and committee
    return None


def _read_title(lines, index: int, first_line: str) -> tuple[str, int]:
    """(title, index after it). It ends at a blank line, a MOTION: or the next item; OCR blanks inside are skipped."""
    paragraph = [first_line]
    while index < len(lines):
        ahead = lines[index][1]
        if ahead.strip() and not (VOTE_LINE.match(ahead) or ITEM_START.match(ahead)):
            paragraph.append(ahead)
            index += 1
        elif not ahead.strip() and _title_goes_on(lines, index):
            index += 1
        else:
            break
    return unspace(join(paragraph)), index


def _voted_on(kind: str, joined: str, context: list[str], item: Item | None, item_voted: bool) -> tuple[list, str]:
    """(item numbers, title) of a motion. Unknown is ([], ""), and check_motion flags it."""
    target = re.search(r"amend Item #\s*(\d+)", joined, re.IGNORECASE) \
        or re.search(r"hold (?:this )?Item #\s*(\d+)", joined, re.IGNORECASE)
    special = SPECIAL_ITEM.search(joined)
    if target:
        numbers = [int(target.group(1))]
    elif special:
        numbers = []  # its own vote, e.g. an amendment to the budget
    elif LOST_ITEM.match(joined) or any(LOST_TITLE.match(line) for line in context) \
            or (kind == MAIN and item_voted and not joined):
        numbers = []  # OCR lost the item's number, or a second roll call with no heading
    else:
        numbers = [item.number] if item else []
    if item and numbers == [item.number]:
        return numbers, item.title
    return numbers, unspace(special.group(1).strip()) if special else ""


def _read_result(lines, index: int, motion: Motion) -> int:
    """Finds the result within 12 lines, before the next item or motion. Returns the index after it."""
    for look in range(index, min(len(lines), index + 12)):
        ahead = lines[look][1]
        if RESULT.match(ahead):
            motion.result = ahead.strip()
            return look + 1
        if ahead.strip() and (ITEM_START.match(ahead) or VOTE_LINE.match(ahead)):
            break
    return index


def read_motions(pages: list[str]) -> list[Motion]:
    lines = clean_lines(pages)
    motions = []
    item = None
    item_voted = False  # the item already had its main vote
    consent_items = None  # the consent agenda's item numbers, until its roll call
    context = []

    index = 0
    while index < len(lines):
        page, line = lines[index]
        text = line.strip()

        if not text:
            index += 1
            continue

        consent = CONSENT_START.search(text)
        if consent:
            consent_items = item_numbers(consent.group(1))
            context = [text]
            index += 1
            continue
        started = _item_start(lines, index)
        if started:
            number, first_line, index = started
            title, index = _read_title(lines, index, first_line)
            item = Item(number, title, page)
            item_voted = False
            if consent_items is None or item.number not in consent_items:
                context = []
            continue

        vote_line = VOTE_LINE.match(line)
        if vote_line and _label(vote_line) == "MOTION":
            joined = join(context)
            kind = motion_kind(joined, consent_items is not None)
            if kind == CONSENT:
                numbers, title = consent_items, ""
                consent_items = None
            elif kind == MINUTES_APPROVAL:
                numbers, title = [], ""
            else:
                numbers, title = _voted_on(kind, joined, context, item, item_voted)
            motion = Motion(len(motions) + 1, page, kind, numbers, title, joined)
            if kind == MAIN:
                item_voted = True
            index = _read_roll_call(lines, index, motion)
            index = _read_result(lines, index, motion)
            motions.append(motion)
            context = []
            continue

        context.append(text)
        index += 1
    return motions


# "COUNCILMEMBERS ...", "COUNCILWOMEN GREEN AND ...", "CHAIRWOMAN SWEARENGEN-WASHINGTON".
MEMBER_SPONSOR = re.compile(
    r"^(?:THE\s+)?(COUNCIL\s?(?:MEMBERS?|MAN|WOMAN|MEN|WOMEN)|CHAIRMAN|CHAIRWOMAN)\s+(.*)$"
)


def item_details(title: str) -> tuple[str, str, list[str]]:
    """(ordinance number, reading, sponsors) from a title in capitals, e.g. ("5943", "third", ["Spinosa", "Green"]).
    The item's own ordinance number is the last one; an earlier one is a law it amends."""
    ordinances = re.findall(r"ORDINANCE NO\.?\s*(\d{3,5})", title)
    reading = re.search(r"UP FOR (FIRST|SECOND|THIRD)", title)
    sponsors = []
    # "FORD SR., CANALE" -> "FORD, CANALE"; at the end, "FORD SR." keeps its full stop.
    plain = re.sub(r",?\s+(SR|JR)\.(?=\s*,)", "", title)
    plain = re.sub(r",?\s+(SR|JR)\.", ".", plain)
    sponsored = re.search(r"SPONSORED BY\s+(.*?)\.(?:\s|\(|$)", plain)
    if sponsored:
        text = " ".join(sponsored.group(1).split())
        member = MEMBER_SPONSOR.match(text)
        if member:
            sponsors = [name.title() for name in split_names(member.group(2))]
        else:
            sponsors = [text.title()]  # not a member, e.g. "The Administration"
    return (
        ordinances[-1] if ordinances else "",
        reading.group(1).lower() if reading else "",
        sponsors,
    )


# --- 3. Checks ---

def check_motion(motion: Motion, day: date) -> tuple[dict[str, tuple[str, str]], list[str]]:
    """({slug: (cast, note)}, problems). Every name a member in office that day, each counted once, none missing."""
    seats = {surname.lower(): slug for surname, slug in seats_on(day).items()}
    casts, problems = {}, []
    if not motion.casts:
        return casts, problems  # a withdrawn motion has no roll call
    if motion.kind not in (CONSENT, MINUTES_APPROVAL) and not motion.item_numbers and not motion.title:
        problems.append("the item this vote is on could not be identified (its number is missing on the page)")
    for written, cast, note in motion.casts:
        # "Spinosa Swearengen-Washington", with the comma missing, is two names.
        words = written.split()
        names = words if len(words) > 1 and all(word.lower() in seats for word in words) else [written]
        for name in names:
            slug = seats.get(name.strip().lower())
            if slug is None:
                problems.append(f"{name!r} is not a council member on {day:%b %d, %Y}")
            elif slug not in casts:
                casts[slug] = (cast, note)
            elif not (cast == casts[slug][0] == "none"):  # "did not vote" and "absent" both: still no vote
                problems.append(f"{name} is counted twice")
    missing = sorted(set(seats.values()) - set(casts))
    if missing:
        problems.append(f"Not in the roll call: {', '.join(missing)}")
    return casts, problems


# --- Reading one copy ---

def read_minutes(document: Document, report=print) -> list[RollCall] | None:
    """The roll calls that passed every check. Problems go in document.problem. None if unreadable: tried next run."""
    pages = pages_of(document, report)
    if pages is None:
        return None
    day = document.date
    motions = read_motions(pages)
    problems, failed, calls = [], [], []
    printed = printed_date(pages)
    # The city once linked one meeting to another's minutes. The year is not compared: January minutes can print
    # last year.
    other_day = printed and (printed.month, printed.day) != (day.month, day.day)
    if other_day:
        problems.append(f"These minutes are dated {printed:%b %d, %Y}, not {day:%b %d, %Y}: the city's link may "
                        "open the wrong file. Their votes were not read.")
        motions = []
    for motion in motions:
        casts, vote_problems = check_motion(motion, day)
        if vote_problems:
            failed.append(f"PDF page {motion.page}: {'; '.join(vote_problems)}")
        elif casts:  # a withdrawn motion has no roll call
            calls.append(RollCall(day, motion, casts, f"{document.url}#page={motion.page}"))

    # One motion read for every MOTION: line, so a missed one is flagged.
    expected = count_motion_lines(pages)
    if not other_day and expected != len(motions):
        problems.append(f"The minutes have {expected} MOTION lines but {len(motions)} motions were read.")
    if failed:
        problems.append(f"{len(failed)} of {len(motions)} roll calls failed their checks; their votes were not added "
                        "to the dossiers:")
        problems += failed
    document.problem = "\n".join(problems)
    document.save(update_fields=["text", "problem"])
    report(f"Read {document}: {len(motions)} motions, {len(failed)} flagged"
           + (f". Problem: {problems[0]}" if problems else ""))
    return calls


def printed_date(pages: list[str]) -> date | None:
    """The meeting date printed on the pages (the most common one, in case OCR misreads a page)."""
    dates = Counter(found.group(0).strip() for page in pages for line in page.splitlines()
                    if (found := PAGE_DATE.match(line)))
    if not dates:
        return None
    return datetime.strptime(dates.most_common(1)[0][0], "%B %d, %Y").date()
