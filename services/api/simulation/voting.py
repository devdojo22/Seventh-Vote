"""M5 step 3: the server-side vote engine.

From Claude's stances, who is present, and the workspace's vote rules, it works out how many votes an item needs
(the threshold), the whip count, the outcome, the pivotal members and who to talk to first.

This is the only place the vote math is done: the frontend shows the analysis it returns and counts nothing
itself (the old frontend pivotal.ts and analyze-session.ts are gone). One exception to keep in step: the Session
form's threshold preview line still uses frontend/src/lib/simulation/thresholds.ts and the rule building in
lib/council-profile.ts, so a change to thresholds or action rules here should be made there too.
Pure functions, no database access, except member_facts(), which reads one DossierVersion.
"""

import math
import re
from dataclasses import dataclass

# ---- stances, asks, rules

ABSTAIN = "Abstain"
# How a predicted abstention counts (M6, option A): the member is present and does not vote yes. It is in the
# "majority of members present" count and never a yes vote, so it scores 0 like Undecided. When the ask is to block
# the item it counts toward the block, as a no would (_blocks_as_abstention), except on a consent item, where only an
# objection decides. On a full-membership vote nothing else changes: the threshold is out of all seats anyway.
# Analyses saved before M6 carry "pending": they were counted like Undecided, also when blocking.
ABSTENTION_RULE = "present"
STANCE_SCORES = {"Strong Oppose": -2, "Lean Oppose": -1, "Undecided": 0, ABSTAIN: 0, "Lean Support": 1,
                 "Strong Support": 2}
# Strongest opposition first, the order of the tally.
STANCE_ORDER = tuple(STANCE_SCORES)

# Every ask asks the council to pass the item, except Oppose, which asks it to block it.
ASK_DIRECTIONS = {
    "Approval": "support",
    "Funding": "support",
    "Ordinance change": "support",
    "Resolution of support": "support",
    "Oppose": "oppose",
}

ORDINARY_ID = "ordinary"
ORDINARY_LABEL = "Ordinary ordinance or resolution"

DEFAULT_PROCEDURE = {"recusal": "excluded", "tieBreak": "fails"}

# ---- member facts (what the pivotal ranking needs to know about a member)

FULL_RECORD = 16  # record depth: Strong from 16, Moderate from 11, else Thin
RECORD_BAR_FULL = 20  # the record-depth bar on the member card is full at this score
MOVABILITY_BASE = {"undecided": 100, "lean": 72, "firm": 35}
CONFIDENCE_FACTOR = {"High": 0.78, "Medium": 0.9, "Low": 1}
RECORD_DEPTH_FACTOR = {"Thin": 1.12, "Moderate": 1.06, "Strong": 0.94}
MAYOR_POSTURE_FACTOR = {"ally": 1.05, "independent": 1, "critic": 0.9}
OUTREACH_LIMIT = 3

_HTTP_URL = re.compile(r"^https?://")
_CHAIR = re.compile(r"chair", re.IGNORECASE)
# A committee role that isn't held now; the same rule as the frontend's primaryRole (lib/members.ts).
_NOT_A_CURRENT_ROLE = re.compile(r"\b(former|past|previous|outgoing|emeritus|elect|incoming|no role)\b",
                                 re.IGNORECASE)


@dataclass(frozen=True)
class MemberFacts:
    key_records: int = 0
    issue_topics: int = 0
    sourced_quotes: int = 0  # quotes with an http(s) source link
    mayor_relationship: str = ""
    leadership_role: str = ""
    committee_roles: tuple = ()
    # The council offices held when the run is made, from the workspace's officer terms (council.officers).
    council_offices: tuple = ()

    @property
    def record_score(self):
        return self.key_records + self.issue_topics * 2 + self.sourced_quotes

    @property
    def record_percent(self):
        """How full the record-depth bar is, 0-100."""
        return round(min(100, self.record_score / RECORD_BAR_FULL * 100))

    @property
    def record_depth(self):
        score = self.record_score
        if score >= FULL_RECORD:
            return "Strong"
        if score >= 11:
            return "Moderate"
        return "Thin"

    @property
    def mayor_posture(self):
        text = self.mayor_relationship.lower().strip()
        if re.match(r"^(ally|cooperative)", text):
            return "ally"
        if re.match(r"^(critic|oppos|skeptic|adversar)", text):
            return "critic"
        return "independent"

    @property
    def influence(self):
        """Tie-break weight for a current council office and current committee chairs. The office comes from the
        workspace's officer terms, not the free-text leadership role, which also describes past and future roles
        ("none for 2027 (Chairwoman during 2026)"). Committee roles no longer held ("Former chair", "Chair (2023);
        no role 2025-2026") don't count."""
        current_chair = any(
            _CHAIR.search(role) and not _NOT_A_CURRENT_ROLE.search(role) for role in self.committee_roles
        )
        return 2 if self.council_offices or current_chair else 0


def member_facts(version, council_offices=()):
    """The facts for one DossierVersion, read the way the frontend reads the same dossier (dossierToMember).
    `council_offices`: the office titles the member holds when the run is made (council.officers)."""
    mayor = version.mayor_alignment if isinstance(version.mayor_alignment, dict) else {}
    has_parts = any(mayor.get(k) for k in ("relationship", "sourceName", "sourceUrl"))
    # Without a relationship or source, the frontend reads the posture from the example text.
    relationship = mayor.get("relationship", "") if has_parts else mayor.get("example", "")

    committees = {}
    for entry in version.committees if isinstance(version.committees, list) else []:
        if isinstance(entry, dict) and entry.get("committee"):
            committees[entry["committee"]] = entry.get("role", "")  # one per committee, the last wins
    positions = version.issue_positions if isinstance(version.issue_positions, list) else []
    topics = {p.get("topic") for p in positions if isinstance(p, dict)}  # one per topic, as the frontend keys them

    return MemberFacts(
        key_records=version.key_records.count(),
        issue_topics=len(topics),
        sourced_quotes=sum(1 for q in version.quotes.all() if _HTTP_URL.match(q.source_url or "")),
        mayor_relationship=relationship or "",
        leadership_role=version.leadership_role or "None",
        committee_roles=tuple(committees.values()),
        council_offices=tuple(council_offices),
    )


@dataclass(frozen=True)
class Row:
    """One member in a session. A present member has Claude's stance and confidence; absent and recused do not."""

    member_id: str
    participation: str  # "present" | "absent" | "recused"
    stance: str | None = None
    confidence: str | None = None
    facts: MemberFacts = MemberFacts()

    @property
    def present(self):
        return self.participation == "present"

    @property
    def score(self):
        return STANCE_SCORES[self.stance] if self.present else 0


# ---- rules

def _fraction_of(count, numerator, denominator):
    """At least numerator/denominator of count, never less than 1."""
    return max(1, math.ceil((count * numerator) / denominator))


def _action_rule(action, seat_count):
    base = {"id": action["id"], "label": action["label"], "verified": action["verified"], "note": action["note"]}
    threshold = action["threshold"]
    kind = threshold["type"]
    if kind == "count":
        return {**base, "basis": "full", "needed": threshold["needed"]}
    if kind == "fraction":
        if threshold["of"] == "seats":
            return {**base, "basis": "full",
                    "needed": _fraction_of(seat_count, threshold["numerator"], threshold["denominator"])}
        return {**base, "basis": "present",
                "fraction": {"numerator": threshold["numerator"], "denominator": threshold["denominator"]}}
    if kind == "present_majority":
        return {**base, "basis": "present"}
    return {**base, "basis": "consent"}


def seat_count_for(vote_rules, member_count):
    return vote_rules["bodySize"] if vote_rules else member_count


def action_rules(vote_rules, seat_count):
    """Every action type's rule: the workspace's saved rules, or a working inference until they are set."""
    if vote_rules:
        ordinary = {"id": ORDINARY_ID, "label": ORDINARY_LABEL, "basis": "full",
                    "needed": vote_rules["majorityThreshold"], "verified": True,
                    "note": "From this workspace’s vote rules"}
        return [ordinary, *(_action_rule(a, seat_count) for a in vote_rules.get("actions", []))]
    return [
        {"id": ORDINARY_ID, "label": ORDINARY_LABEL, "basis": "full", "needed": seat_count // 2 + 1,
         "verified": False,
         "note": "Working inference only · a majority of seats until this workspace’s vote rules are set"},
        {"id": "defer_drop", "label": "Defer or drop item", "basis": "present", "verified": False,
         "note": "Working inference only · majority of members present"},
        {"id": "consent", "label": "Consent-routed item", "basis": "consent", "verified": False,
         "note": "Working inference only · one objection removes the item from consent"},
    ]


def procedure_of(vote_rules):
    if not vote_rules:
        return dict(DEFAULT_PROCEDURE)
    return {"recusal": vote_rules.get("recusal", "excluded"), "tieBreak": vote_rules.get("tieBreak", "fails")}


def quorum_of(vote_rules):
    """Members who must be present for business, or None until the workspace's vote rules are set."""
    return vote_rules.get("quorum") if vote_rules else None


def quorum_check(rows, quorum, procedure=None):
    """Whether enough members are present to do business. Recused members count toward quorum only when the
    workspace's procedure counts them as present."""
    if quorum is None:
        return None
    procedure = procedure or DEFAULT_PROCEDURE
    present = sum(1 for r in rows if r.present)
    if procedure["recusal"] == "present":
        present += sum(1 for r in rows if r.participation == "recused")
    return {"required": quorum, "present": present, "met": present >= quorum}


def rule_or_ordinary(rules, action_id):
    """The action type's rule; an unknown action type falls back to ordinary passage."""
    by_id = {r["id"]: r for r in rules}
    return by_id.get(action_id) or by_id[ORDINARY_ID]


# ---- threshold

def _plural(count):
    return "" if count == 1 else "s"


def _present_majority(present, tie_break):
    return max(1, math.ceil(present / 2)) if tie_break == "passes" else present // 2 + 1


def threshold_for(rule, present_count, seat_count, recused=0, procedure=None):
    """How many votes the rule needs, given who is present."""
    procedure = procedure or DEFAULT_PROCEDURE
    base = {"ruleId": rule["id"], "verified": rule["verified"], "note": rule["note"], "abstentions": 0}

    if rule["basis"] == "full":
        needed = rule["needed"]
        return {**base, "basis": "full", "needed": needed, "denominator": seat_count,
                "reachable": needed <= seat_count, "label": f"{needed} of {seat_count}"}

    if rule["basis"] == "consent":
        return {**base, "basis": "consent", "needed": 1, "denominator": present_count,
                "reachable": present_count > 0, "label": "Any 1 member"}

    abstentions = recused if procedure["recusal"] == "present" else 0
    denominator = present_count + abstentions
    fraction = rule.get("fraction")
    needed = (_fraction_of(denominator, fraction["numerator"], fraction["denominator"]) if fraction
              else _present_majority(denominator, procedure["tieBreak"]))
    notes = [rule["note"]]
    if abstentions > 0:
        notes.append(f"{abstentions} recused member{_plural(abstentions)} counted as present")
    if not fraction and procedure["tieBreak"] == "chair" and denominator % 2 == 0:
        notes.append("a tie is decided by the chair")
    return {**base, "note": " · ".join(n for n in notes if n), "abstentions": abstentions, "basis": "present",
            "needed": needed, "denominator": denominator, "reachable": present_count > 0 and needed <= present_count,
            "label": f"{needed} of {denominator} present" if denominator > 0 else "No members present"}


def goal_target(threshold, direction):
    """Votes the requested side needs: the threshold to pass, or enough no votes to block."""
    if threshold["basis"] == "consent" or direction == "support":
        return threshold["needed"]
    return max(1, threshold["denominator"] - threshold["needed"] + 1)


# ---- counting

def voting_rows(rows):
    return [r for r in rows if r.present]


def _goal_score(row, direction):
    return -row.score if direction == "oppose" else row.score


def _blocks_as_abstention(row, direction, threshold):
    """A predicted abstention counts toward a block (ABSTENTION_RULE): it is present and not a yes vote. Not on a
    consent item, where only an objection removes the item and an abstention is none."""
    return row.stance == ABSTAIN and direction == "oppose" and threshold["basis"] != "consent"


def _on_side(row, direction, threshold):
    """A present member counted for the requested side: leaning its way, or abstaining when blocking."""
    return _goal_score(row, direction) > 0 or _blocks_as_abstention(row, direction, threshold)


def goal_count(rows, direction, threshold):
    """The whip count: present members leaning the requested way, and when blocking, predicted abstentions (they
    won't vote yes). When blocking, every seat that can't vote yes also counts toward the block: on a
    full-membership vote that is all seats but the present voters (absent, recused and vacant seats alike, since the
    threshold is out of all seats); otherwise the recused members counted as present (threshold["abstentions"])."""
    voting = voting_rows(rows)
    leaning = sum(1 for r in voting if _on_side(r, direction, threshold))
    if direction != "oppose":
        cannot_vote_yes = 0
    elif threshold["basis"] == "full":
        # threshold["denominator"] is the seat count for a full-membership vote (threshold_for).
        cannot_vote_yes = max(0, threshold["denominator"] - len(voting))
    else:
        cannot_vote_yes = threshold["abstentions"]
    return leaning + cannot_vote_yes


def best_count(rows, direction, threshold):
    """The most the requested side could count with this attendance: the whip count if every present member came
    over. Only present members can move; absent, recused and vacant seats stay where goal_count puts them."""
    voting = voting_rows(rows)
    leaning = sum(1 for r in voting if _on_side(r, direction, threshold))
    return goal_count(rows, direction, threshold) - leaning + len(voting)


def can_reach(rows, direction, threshold, target):
    """Whether the requested side can still reach the target with this attendance. The one test the outcome, the
    pivotal analysis and the whip count share, so they never disagree (consent items have no count to reach)."""
    if threshold["basis"] == "consent":
        return True
    return threshold["reachable"] and best_count(rows, direction, threshold) >= target


def _js_round(x):
    # JavaScript's Math.round: halves round up (Python's round() rounds them to even).
    return math.floor(x + 0.5)


def movability(row, direction):
    """0-100: how open the member is to moving toward the requested side."""
    distance = abs(_goal_score(row, direction))
    base = (MOVABILITY_BASE["undecided"] if distance == 0
            else MOVABILITY_BASE["lean"] if distance == 1 else MOVABILITY_BASE["firm"])
    factor = (CONFIDENCE_FACTOR[row.confidence] * RECORD_DEPTH_FACTOR[row.facts.record_depth]
              * MAYOR_POSTURE_FACTOR[row.facts.mayor_posture])
    return min(100, _js_round(base * factor))


def pivotal_analysis(rows, direction, threshold, target):
    """One-member threshold test: "reach" when the requested side is one vote short, "hold" when it is exactly at
    the target, else "none". Consent items and targets that can't be reached with this attendance (can_reach) have
    no pivotal members. A mode always has candidates: "reach" needs a present member who could still come over,
    "hold" one whose vote could be lost (when only members who can't vote yes make up the count, nobody can)."""
    count = goal_count(rows, direction, threshold)
    if threshold["basis"] == "consent" or not can_reach(rows, direction, threshold, target):
        return {"goalCount": count, "target": target, "mode": "none", "candidates": []}
    mode = "reach" if count == target - 1 else "hold" if count == target else "none"
    voting = voting_rows(rows)
    if mode == "reach":
        pool = [r for r in voting if not _on_side(r, direction, threshold)]
    elif mode == "hold":
        pool = [r for r in voting if _on_side(r, direction, threshold)]
    else:
        pool = []
    if not pool:
        mode = "none"
    candidates = sorted(
        ((r, movability(r, direction)) for r in pool),
        key=lambda c: (-c[1], -c[0].facts.influence),
    )
    return {"goalCount": count, "target": target, "mode": mode, "candidates": candidates}


def sort_rows(rows):
    """Present members first, then strongest support to strongest opposition (stable)."""
    return sorted(rows, key=lambda r: (not r.present, -r.score))


def lobby_ranking(rows, direction, pivot):
    """Who to talk to first: the pivotal members, else the persuadable ones, most movable first."""
    pool = ([r for r, _ in pivot["candidates"]] if pivot["candidates"]
            else [r for r in voting_rows(rows) if abs(r.score) <= 1])
    ranked = sorted(pool, key=lambda r: (-movability(r, direction), -r.facts.influence))
    return ranked[:OUTREACH_LIMIT]


# ---- whip count

# Whip groups by goal score: a member's stance seen from the requested side (+2 firmly with it, -2 firmly against).
WHIP_GROUPS = {2: "firm", 1: "leaning", 0: "undecided", -1: "leaningAgainst", -2: "firmAgainst"}
# A predicted abstention has its own group, shown apart from the undecided. It is counted like them, except when
# blocking, where it counts toward the block (ABSTENTION_RULE).
WHIP_GROUP_ORDER = ("firm", "leaning", "undecided", "abstaining", "leaningAgainst", "firmAgainst", "notVoting")


def _whip_group(row, direction):
    return "abstaining" if row.stance == ABSTAIN else WHIP_GROUPS[_goal_score(row, direction)]


def _by_movability(rows, direction):
    """Most movable toward the requested side first; chairs and emeritus leaders break ties (stable)."""
    return sorted(rows, key=lambda r: (-movability(r, direction), -r.facts.influence))


def whip_count(rows, direction, threshold, target):
    """The whip sheet for one vote, all derived from the workspace's threshold (never a fixed seat count).

    groups:     member ids per whip group, most movable first (not voting last).
    secured:    members firmly on the requested side.
    likely:     goalCount, i.e. firm + leaning, plus members who can't vote yes when blocking (structural) and,
                when blocking, the abstaining members (predicted, so likely, not secured).
    needed:     votes still to win to reach the target (0 once reached).
    cushion:    votes to spare above the target (0 when short).
    flipPath:   the fewest members to win, most movable first: undecided and abstaining (one list, in movability
                order; abstaining only when passing, since when blocking they already count), then leaning against,
                then firm against. Shorter than `needed` when not enough present members can move.
    status:     "secured" (firm votes alone reach the target), "likely" (reached only with leaners),
                "short" (a flip path closes the gap), "unreachable" (it can't), "consent" (consent item: one
                objection decides it, there is no count to whip).
    """
    voting = voting_rows(rows)
    ordered = _by_movability(voting, direction)
    groups = {key: [] for key in WHIP_GROUP_ORDER}
    for row in ordered:
        groups[_whip_group(row, direction)].append(row)
    groups["notVoting"] = [r for r in rows if not r.present]

    count = goal_count(rows, direction, threshold)
    blocking_abstentions = sum(1 for r in voting if _blocks_as_abstention(r, direction, threshold))
    structural = count - len(groups["firm"]) - len(groups["leaning"]) - blocking_abstentions
    secured = len(groups["firm"]) + structural
    needed = max(0, target - count)
    # Abstaining members move like undecided ones, so they share the first place in the flip path, unless they
    # already count toward a block.
    neutral = [r for r in ordered if _whip_group(r, direction) in ("undecided", "abstaining")
               and not _on_side(r, direction, threshold)]
    flippable = neutral + groups["leaningAgainst"] + groups["firmAgainst"]
    flip_path = flippable[:needed]

    if threshold["basis"] == "consent":
        status, flip_path = "consent", []
    elif not can_reach(rows, direction, threshold, target):  # the flip path can't close the gap
        status = "unreachable"
    elif needed:
        status = "short"
    elif secured >= target:
        status = "secured"
    else:
        status = "likely"

    ids = lambda members: [r.member_id for r in members]  # noqa: E731
    return {
        "target": target,
        "secured": secured,
        "likely": count,
        "structural": structural,
        "needed": needed,
        "cushion": max(0, count - target),
        "status": status,
        "groups": {key: ids(members) for key, members in groups.items()},
        "flipPath": ids(flip_path),
    }


def consent_objectors(rows):
    """Members most likely to pull a consent item, riskiest first."""
    pool = [r for r in voting_rows(rows) if r.score <= 0]
    return sorted(pool, key=lambda r: (r.score, -movability(r, "support")))


def tally(rows):
    """Members per stance, strongest opposition first, plus those not voting."""
    voting = voting_rows(rows)
    counts = {stance: sum(1 for r in voting if r.stance == stance) for stance in STANCE_ORDER}
    return {**counts, "notVoting": len(rows) - len(voting)}


def _has_no_direct_evidence(row):
    return row.stance == "Undecided" and row.confidence == "Low"


# ---- the whole analysis

def analyze_session(rows, rule, seat_count, direction, procedure=None, quorum=None):
    """The full vote analysis for one session, as JSON-ready data (members by id). Without a quorum present the
    body cannot act, so the outcome is "no_quorum" whatever the count."""
    rows = sort_rows(rows)
    voting = voting_rows(rows)
    recused = sum(1 for r in rows if r.participation == "recused")
    threshold = threshold_for(rule, len(voting), seat_count, recused=recused, procedure=procedure)
    target = goal_target(threshold, direction)
    count = goal_count(rows, direction, threshold)
    pivot = pivotal_analysis(rows, direction, threshold, target)
    reachable = can_reach(rows, direction, threshold, target)

    outcome = "met" if count >= target else "short"
    if threshold["basis"] == "consent":
        outcome = "consent"
    # Unreachable when the rule can't be met at all, or not with these members present (e.g. 7 of 13 needed with
    # only 6 present): the same test as the pivotal analysis and the whip count.
    if not voting or not reachable:
        outcome = "unreachable"
    quorum_status = quorum_check(rows, quorum, procedure)
    if quorum_status and not quorum_status["met"]:
        outcome = "no_quorum"

    unplaced = [r for r in voting if _has_no_direct_evidence(r)]
    counts = tally(rows)
    solid, counter = ("Strong Oppose", "Strong Support") if direction == "oppose" else ("Strong Support",
                                                                                      "Strong Oppose")
    ids = lambda members: [r.member_id for r in members]  # noqa: E731

    return {
        "rule": {"id": rule["id"], "label": rule["label"]},
        "direction": direction,
        "threshold": threshold,
        "target": target,
        "goalCount": count,
        "whip": whip_count(rows, direction, threshold, target),
        "outcome": outcome,
        "quorum": quorum_status,
        "present": len(voting),
        "notVoting": len(rows) - len(voting),
        "tally": counts,
        "breakdown": {
            "solid": counts[solid],
            "persuadable": counts["Lean Oppose"] + counts["Undecided"] + counts[ABSTAIN] + counts["Lean Support"],
            "counter": counts[counter],
        },
        # Predicted abstentions, shown as such, and the rule they were counted by (ABSTENTION_RULE).
        "abstentions": {"members": ids([r for r in voting if r.stance == ABSTAIN]), "rule": ABSTENTION_RULE},
        "pivotal": {
            "mode": pivot["mode"],
            "candidates": [{"memberId": r.member_id, "priority": p} for r, p in pivot["candidates"]],
        },
        # Nobody to talk to first when no conversation can change the result with this attendance (M5 D3).
        "outreach": ids(lobby_ranking(rows, direction, pivot)) if reachable else [],
        "consentObjectors": ids(consent_objectors(rows)),
        # 0-100 per present member, toward the requested side: the "Priority" shown for outreach.
        "movability": {r.member_id: movability(r, direction) for r in voting},
        "evidenceGap": {
            "members": ids(unplaced),
            "decisive": outcome == "short" and count + len(unplaced) >= target,
        },
        "order": ids(rows),
    }


# ---- M5/05: comparison with the actual vote (session-only: computed on request, never saved)

ACTUAL_VOTES = ("yes", "no", "abstain", "absent", "recused")
_CAST = ("yes", "no", "abstain")


def predicted_vote(row):
    """What the simulation predicts for the count: "yes" (support), "no" (opposition), "abstain", or "undecided"
    (no call); members not voting keep their participation."""
    if not row.present:
        return row.participation
    if row.stance == ABSTAIN:
        return "abstain"
    if row.score > 0:
        return "yes"
    if row.score < 0:
        return "no"
    return "undecided"


def _member_result(row, predicted, actual):
    """match / miss on the count (yes vs not yes: an abstention, actual or predicted, counts like a no), no_call
    for undecided,
    attendance_changed when the member's attendance differs from the session's, not_voting otherwise."""
    attended = actual in _CAST
    if row.present != attended or (not row.present and row.participation != actual):
        return "attendance_changed"
    if not row.present:
        return "not_voting"
    if predicted == "undecided":
        return "no_call"
    return "match" if (predicted == "yes") == (actual == "yes") else "miss"


def item_outcome(*, yes, objections, present, recused, rule, seat_count, procedure=None, quorum=None):
    """How the item ends for a given count, under the session's rule: "passes", "fails", "no_quorum",
    "unreachable", or for a consent item "stays" (no objection) / "pulled"."""
    procedure = procedure or DEFAULT_PROCEDURE
    if quorum is not None:
        counted = present + (recused if procedure["recusal"] == "present" else 0)
        if counted < quorum:
            return "no_quorum"
    threshold = threshold_for(rule, present, seat_count, recused=recused, procedure=procedure)
    if threshold["basis"] == "consent":
        return "pulled" if objections else "stays"
    if not threshold["reachable"]:
        return "unreachable"
    return "passes" if yes >= threshold["needed"] else "fails"


def compare_votes(rows, actual, rule, seat_count, procedure=None, quorum=None):
    """The session's projection next to the actual vote. `actual` maps every member id in `rows` to one of
    ACTUAL_VOTES (the caller checks that). The actual outcome is counted under the same rule, with the
    actual attendance."""
    members, counts = [], {k: 0 for k in ("match", "miss", "no_call", "attendance_changed", "not_voting")}
    for row in rows:
        predicted = predicted_vote(row)
        result = _member_result(row, predicted, actual[row.member_id])
        counts[result] += 1
        members.append({"memberId": row.member_id, "predicted": predicted, "actual": actual[row.member_id],
                        "result": result})

    voting = voting_rows(rows)
    predicted_yes = sum(1 for r in voting if r.score > 0)
    predicted_no = sum(1 for r in voting if r.score < 0)
    predicted_abstain = sum(1 for r in voting if r.stance == ABSTAIN)
    predicted = item_outcome(
        yes=predicted_yes, objections=predicted_no, present=len(voting),
        recused=sum(1 for r in rows if r.participation == "recused"),
        rule=rule, seat_count=seat_count, procedure=procedure, quorum=quorum,
    )

    votes = list(actual.values())
    tally_actual = {v: votes.count(v) for v in ACTUAL_VOTES}
    actual_present = sum(tally_actual[v] for v in _CAST)
    actual_outcome = item_outcome(
        yes=tally_actual["yes"], objections=tally_actual["no"], present=actual_present,
        recused=tally_actual["recused"], rule=rule, seat_count=seat_count, procedure=procedure, quorum=quorum,
    )
    actual_threshold = threshold_for(rule, actual_present, seat_count, recused=tally_actual["recused"],
                                     procedure=procedure or DEFAULT_PROCEDURE)

    called = counts["match"] + counts["miss"]
    return {
        "rule": {"id": rule["id"], "label": rule["label"]},
        "members": members,
        "summary": {
            "called": called,
            "matched": counts["match"],
            "missed": counts["miss"],
            "noCall": counts["no_call"],
            "attendanceChanged": counts["attendance_changed"],
            # Share of called members whose yes / not-yes matched; None when nobody was called.
            "accuracy": round(counts["match"] / called, 4) if called else None,
        },
        "predicted": {"yes": predicted_yes, "no": predicted_no, "abstain": predicted_abstain,
                      "undecided": len(voting) - predicted_yes - predicted_no - predicted_abstain,
                      "outcome": predicted},
        "actual": {**tally_actual, "present": actual_present, "threshold": actual_threshold,
                   "outcome": actual_outcome},
        "outcomeMatched": predicted == actual_outcome,
    }
