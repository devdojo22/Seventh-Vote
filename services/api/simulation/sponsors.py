"""Which council members sponsor an agenda item.

Sponsors come from the agenda's optional `sponsors` list (names or slugs) and from sponsor phrases in the title
or description ("Sponsors: Green and Cooper-Sutton", "SPONSORED BY COUNCILMEMBERS GREEN, SPINOSA, AND WHITE"),
the way Memphis agendas and minutes write them. A sponsor is told so in the member's question, and the
simulation rules make a sponsor Strong Support."""

import re

SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "dr", "mr", "ms", "mrs"}
# A sponsor label ("Sponsor:", "Sponsors:", "Co-sponsors:") or "sponsored by". The bare verb ("the city will
# sponsor the Green Street festival") is not a sponsor phrase, so the names after it aren't taken as sponsors.
SPONSOR_PHRASE = re.compile(r"\b(?:co-?)?sponsors?\s*:|\b(?:co-?)?sponsored\s+by\b", re.IGNORECASE)
# A sentence ends at ". " except after an initial ("J.") or a title or suffix ("Dr.", "Jr.").
SENTENCE_END = re.compile(
    r"(?<!\b[A-Za-z])(?<!\bDr)(?<!\bJr)(?<!\bSr)(?<!\bMr)(?<!\bMs)(?<!\bMrs)\.(?:\s|$)|[\n;()]", re.IGNORECASE
)
SPAN_LIMIT = 300


def _tokens(name):
    return [t for t in re.split(r"[\s,]+", name) if t]


def _surname(name):
    words = [t for t in _tokens(name) if t.strip(".").lower() not in SUFFIXES]
    return words[-1] if words else ""


def _name_pattern(name):
    """The member's surname, with any of their other name words (and titles) directly before it, so that
    "J. Ford Canale" is one match for Canale and not also a match for a member named Ford."""
    surname = _surname(name)
    if not surname:
        return None
    others = {t for t in _tokens(name) if t != surname} | {"Dr.", "Dr", "Councilman", "Councilwoman",
                                                           "Councilmember", "Chairman", "Chairwoman"}
    prefix = "|".join(re.escape(t) for t in sorted(others, key=len, reverse=True))
    suffix = r"(?:,?\s+(?:Jr|Sr)\.?)?"
    return re.compile(rf"(?<![\w-])(?:(?:{prefix})\s+)*{re.escape(surname)}(?![\w-]){suffix}", re.IGNORECASE)


def sponsor_spans(text):
    """The parts of `text` that name sponsors: from each sponsor phrase to the end of its sentence."""
    spans = []
    for phrase in SPONSOR_PHRASE.finditer(text or ""):
        rest = text[phrase.end():phrase.end() + SPAN_LIMIT]
        end = SENTENCE_END.search(rest)
        spans.append(rest[:end.start()] if end else rest)
    return spans


def match_members(text, members):
    """The members (from `members`, [(key, name)]) named in `text`, as a set of keys. Where two members' matches
    overlap ("Ford" inside "J. Ford Canale"), the longer match wins."""
    found = []
    for key, name in members:
        pattern = _name_pattern(name)
        if pattern:
            found += [(m.start(), m.end(), key) for m in pattern.finditer(text)]
    found.sort(key=lambda f: (f[0] - f[1], f[0]))  # longest first
    taken, keys = [], set()
    for start, end, key in found:
        if any(start < t_end and t_start < end for t_start, t_end in taken):
            continue
        taken.append((start, end))
        keys.add(key)
    return keys


def find_sponsors(agenda, members):
    """The keys of the members who sponsor `agenda`.

    agenda:  the validated agenda ({"title", "description", "sponsors"?})
    members: [(key, name, slug)] for every active council member, so overlapping names are told apart"""
    named = [(key, name) for key, name, _ in members]
    keys = set()
    for entry in agenda.get("sponsors") or []:
        by_slug = {key for key, _, slug in members if slug and slug.lower() == entry.strip().lower()}
        keys |= by_slug or match_members(entry, named)
    for text in (agenda.get("title", ""), agenda.get("description", "")):
        for span in sponsor_spans(text):
            keys |= match_members(span, named)
    return keys
