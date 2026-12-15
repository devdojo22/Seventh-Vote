"""A predicted abstention ("Abstain"): identified everywhere, and counted as present but not yes
(simulation.voting.ABSTENTION_RULE, M6 option A): like Undecided when passing an item or on a consent item, like a
no when blocking. Claude may give it only with evidence (ai.llm)."""

import copy

from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from rest_framework.test import APITestCase

from ai.llm import ANSWER_SHAPE, INSTRUCTIONS, STANCES, answer_checks
from ai.tests.helpers import CLAUDE_ANSWER, caller, claude_reply, fake_claude, make_dossier
from simulation.tests.test_voting import MEMPHIS_RULES, NO_QUORUM_RULE, analyze, rows
from simulation.voting import (
    ABSTENTION_RULE, action_rules, compare_votes, procedure_of, quorum_of, rule_or_ordinary, seat_count_for,
)

SUPPORT, LEAN, UNDECIDED, ABSTAIN, AGAINST, OPPOSE = (
    "Strong Support", "Lean Support", "Undecided", "Abstain", "Lean Oppose", "Strong Oppose")
ACTIONS = ("ordinary", "defer_drop", "veto_override", "two_thirds_present", "censure", "consent")


def without_abstain_labels(analysis):
    """The analysis with everything that only labels an abstention taken out: what the vote math produced."""
    a = copy.deepcopy(analysis)
    del a["abstentions"]
    tally = a.pop("tally")
    a["tally"] = {**tally, UNDECIDED: tally[UNDECIDED] + tally.get(ABSTAIN, 0)}
    a["tally"].pop(ABSTAIN, None)
    groups = a["whip"].pop("groups")
    a["whip"]["groups"] = {key: members for key, members in groups.items() if key not in ("undecided", "abstaining")}
    a["whip"]["neutral"] = sorted(groups["undecided"] + groups.get("abstaining", []))
    return a


def mixed_sessions():
    """Sessions across attendance and the Rules of Procedure, each as (session, abstaining at, rules): every other
    Undecided member is the one to abstain, so both kinds are mixed in one session."""
    pool = [SUPPORT, LEAN, UNDECIDED, AGAINST, OPPOSE, UNDECIDED]
    for present in range(1, 14):
        for absent in (0, 2, 13 - present):
            if present + absent > 13:
                continue
            recused = 13 - present - absent
            for shift in range(len(pool)):
                session = ([pool[(i + shift) % len(pool)] for i in range(present)]
                           + ["absent"] * absent + ["recused"] * recused)
                undecided_at = [i for i, s in enumerate(session) if s == UNDECIDED]
                if not undecided_at:
                    continue
                for recusal in ("excluded", "present"):
                    yield session, set(undecided_at[::2]), {**MEMPHIS_RULES, "recusal": recusal}


def swap(session, at, stance):
    return [stance if i in at else s for i, s in enumerate(session)]


def vote_math(analysis):
    """What decides the vote, without who is ranked first: an abstainer and a no-voter differ in movability, so the
    pivotal order and the outreach list may too."""
    whip = analysis["whip"]
    return {
        "outcome": analysis["outcome"],
        "threshold": analysis["threshold"],
        "target": analysis["target"],
        "goalCount": analysis["goalCount"],
        "whip": {k: whip[k] for k in ("secured", "likely", "structural", "needed", "cushion", "status", "flipPath")},
        "pivotal": {"mode": analysis["pivotal"]["mode"],
                    "members": sorted(c["memberId"] for c in analysis["pivotal"]["candidates"])},
        "evidenceGap": analysis["evidenceGap"],
    }


class AbstainCountsLikeUndecidedWhenPassingTests(SimpleTestCase):
    """When passing an item, and on any consent item, an abstention is present and not a yes, as Undecided is: the
    same session with some Undecided members marked Abstain instead gives the same outcome, counts, whip, pivotal
    members and outreach."""

    def test_same_math_across_attendance_and_rules(self):
        checked = 0
        for session, at, rules in mixed_sessions():
            swapped = swap(session, at, ABSTAIN)
            for action in ACTIONS:
                for direction in ("support", "oppose") if action == "consent" else ("support",):
                    with self.subTest(session=swapped, rules=rules, action=action, direction=direction):
                        before = analyze(session, action, direction, vote_rules=rules)
                        after = analyze(swapped, action, direction, vote_rules=rules)
                        self.assertEqual(without_abstain_labels(after), without_abstain_labels(before))
                        checked += 1
        self.assertGreater(checked, 1000)


class AbstainCountsTowardABlockTests(SimpleTestCase):
    """Option A: when blocking, an abstention counts toward the block as a no would, since it is not a yes vote."""

    def test_blocking_math_is_the_same_as_for_a_no(self):
        checked = 0
        for session, at, rules in mixed_sessions():
            for action in ACTIONS:
                if action == "consent":  # only an objection removes a consent item (the passing tests above)
                    continue
                with self.subTest(session=session, at=at, rules=rules, action=action):
                    as_no = analyze(swap(session, at, AGAINST), action, "oppose", vote_rules=rules)
                    as_abstain = analyze(swap(session, at, ABSTAIN), action, "oppose", vote_rules=rules)
                    self.assertEqual(vote_math(as_abstain), vote_math(as_no))
                    checked += 1
        self.assertGreater(checked, 500)

    def test_an_abstention_can_decide_a_block(self):
        # Defer or drop (majority of members present), all 13 present: 7 yes votes pass it, so 7 not-yes votes block.
        six_against = [SUPPORT] * 6 + [UNDECIDED] + [OPPOSE] * 6
        with_abstainer = [SUPPORT] * 6 + [ABSTAIN] + [OPPOSE] * 6
        undecided = analyze(six_against, "defer_drop", "oppose")
        abstain = analyze(with_abstainer, "defer_drop", "oppose")
        self.assertEqual((undecided["target"], undecided["goalCount"], undecided["outcome"]), (7, 6, "short"))
        self.assertEqual((abstain["target"], abstain["goalCount"], abstain["outcome"]), (7, 7, "met"))
        whip = abstain["whip"]
        # Counted as likely, not secured: it is a prediction, and not one of the firm votes.
        self.assertEqual((whip["secured"], whip["likely"], whip["status"]), (6, 7, "likely"))
        self.assertEqual(whip["groups"]["abstaining"], ["m6"])
        self.assertEqual(whip["flipPath"], [])
        # The block holds on the abstainer as much as on the firm no votes: losing any one of them loses it.
        self.assertEqual(abstain["pivotal"]["mode"], "hold")
        self.assertIn("m6", [c["memberId"] for c in abstain["pivotal"]["candidates"]])

    def test_an_abstention_is_not_in_the_flip_path_when_blocking(self):
        # 7 present: 4 yes votes pass it, so 4 not-yes votes block it (7 - 4 + 1). 2 against + 1 abstaining = 3.
        a = analyze([OPPOSE] * 2 + [ABSTAIN] + [LEAN] * 4 + ["absent"] * 6, "defer_drop", "oppose")
        self.assertEqual((a["target"], a["goalCount"]), (4, 3))
        self.assertEqual(a["whip"]["needed"], 1)
        self.assertNotIn("m2", a["whip"]["flipPath"])
        self.assertEqual(len(a["whip"]["flipPath"]), 1)

    def test_when_passing_an_abstention_is_still_in_the_flip_path(self):
        a = analyze([SUPPORT] * 6 + [ABSTAIN] + [OPPOSE] * 6, "defer_drop", "support")
        self.assertEqual((a["target"], a["goalCount"]), (7, 6))
        self.assertEqual(a["whip"]["flipPath"], ["m6"])

    def test_a_full_membership_block_counts_it_too(self):
        # Censure needs 9 of 13 whatever the attendance, so 5 not-yes seats block it.
        a = analyze([SUPPORT] * 8 + [ABSTAIN] + [OPPOSE] * 4, "censure", "oppose")
        self.assertEqual((a["target"], a["goalCount"], a["outcome"]), (5, 5, "met"))

    def test_a_consent_item_does_not_count_it_as_an_objection(self):
        a = analyze([SUPPORT] * 12 + [ABSTAIN], "consent", "oppose")
        self.assertEqual(a["goalCount"], 0)
        self.assertEqual(a["whip"]["status"], "consent")

    def test_low_confidence_abstain_is_not_an_evidence_gap(self):
        # Undecided with Low confidence means "no direct evidence"; Abstain always rests on evidence.
        undecided = analyze([LEAN] * 6 + [UNDECIDED] + [AGAINST] * 6, confidence="Low")
        abstain = analyze([LEAN] * 6 + [ABSTAIN] + [AGAINST] * 6, confidence="Low")
        self.assertEqual(undecided["evidenceGap"]["members"], ["m6"])
        self.assertEqual(abstain["evidenceGap"], {"members": [], "decisive": False})
        self.assertEqual((abstain["outcome"], abstain["goalCount"]), (undecided["outcome"], undecided["goalCount"]))


class AbstainIdentifiedTests(SimpleTestCase):
    def test_abstentions_are_listed_with_their_rule(self):
        a = analyze([SUPPORT] * 6 + [ABSTAIN, ABSTAIN] + [AGAINST] * 4 + ["absent"])
        self.assertEqual(ABSTENTION_RULE, "present")
        self.assertEqual(a["abstentions"]["rule"], "present")
        self.assertCountEqual(a["abstentions"]["members"], ["m6", "m7"])
        self.assertEqual(a["tally"][ABSTAIN], 2)
        self.assertEqual(a["tally"][UNDECIDED], 0)
        self.assertCountEqual(a["whip"]["groups"]["abstaining"], ["m6", "m7"])
        self.assertEqual(a["whip"]["groups"]["undecided"], [])
        self.assertEqual(a["breakdown"]["persuadable"], 2 + 4)  # the abstainers and the leaners against

    def test_without_abstentions_the_field_is_empty(self):
        a = analyze([LEAN] * 13)
        self.assertEqual(a["abstentions"], {"members": [], "rule": "present"})
        self.assertEqual(a["tally"][ABSTAIN], 0)
        self.assertEqual(a["whip"]["groups"]["abstaining"], [])

    def test_tally_order_puts_abstain_beside_undecided(self):
        self.assertEqual(list(analyze([LEAN] * 13)["tally"]),
                         [OPPOSE, AGAINST, UNDECIDED, ABSTAIN, LEAN, SUPPORT, "notVoting"])

    def test_every_member_is_in_exactly_one_whip_group(self):
        a = analyze([SUPPORT, LEAN, UNDECIDED, ABSTAIN, AGAINST, OPPOSE, "absent", "recused"] + [LEAN] * 5)
        grouped = [m for members in a["whip"]["groups"].values() for m in members]
        self.assertCountEqual(grouped, [f"m{i}" for i in range(13)])

    def test_an_abstainer_can_be_on_the_flip_path(self):
        a = analyze([LEAN] * 6 + [ABSTAIN] + [AGAINST] * 6)
        self.assertEqual((a["outcome"], a["whip"]["needed"]), ("short", 1))
        self.assertEqual(a["whip"]["flipPath"], ["m6"])


class AbstainComparisonTests(SimpleTestCase):
    """The Compare panel: a predicted abstention is shown as such and scored on yes vs not yes, like an actual one."""

    def compare(self, stances, actual_votes):
        session = rows(*stances)
        seats = seat_count_for(NO_QUORUM_RULE, len(session))
        rule = rule_or_ordinary(action_rules(NO_QUORUM_RULE, seats), "ordinary")
        actual = {f"m{i}": vote for i, vote in enumerate(actual_votes)}
        return compare_votes(session, actual, rule, seats, procedure_of(NO_QUORUM_RULE), quorum_of(NO_QUORUM_RULE))

    def test_predicted_abstain_is_a_not_yes_call(self):
        c = self.compare([ABSTAIN, ABSTAIN, ABSTAIN, UNDECIDED] + [LEAN] * 9,
                         ["abstain", "no", "yes", "yes"] + ["yes"] * 9)
        self.assertEqual([m["predicted"] for m in c["members"][:4]], ["abstain", "abstain", "abstain", "undecided"])
        self.assertEqual([m["result"] for m in c["members"][:4]], ["match", "match", "miss", "no_call"])
        self.assertEqual(c["predicted"], {"yes": 9, "no": 0, "abstain": 3, "undecided": 1, "outcome": "passes"})


class AbstainFromClaudeTests(SimpleTestCase):
    """ai.llm: Claude may answer Abstain, only with evidence; the check flags one without, never changing it."""

    def answer(self, stance, citations, confidence="Medium"):
        return {"stance": stance, "confidence": confidence, "answer": "", "reasoning": "", "concerns": [],
                "levers": [], "questions": [], "citations": [{"label": label} for label in citations]}

    def codes(self, result, given, sponsor=False):
        return [c["code"] for c in answer_checks(result, set(given), [c["label"] for c in result["citations"]],
                                                  sponsor=sponsor)]

    def test_abstain_is_an_allowed_stance(self):
        self.assertIn(ABSTAIN, STANCES)
        self.assertIn(ABSTAIN, ANSWER_SHAPE["properties"]["stance"]["enum"])

    def test_the_prompt_allows_abstain_only_with_evidence(self):
        self.assertIn("- Abstain: the member is likely to be present but vote neither yes nor no", INSTRUCTIONS)
        self.assertIn("Thin, missing or mixed evidence is never a\n  reason for Abstain", INSTRUCTIONS)
        self.assertIn("a sponsor never abstains", INSTRUCTIONS)

    def test_abstain_without_evidence_is_flagged_and_kept(self):
        result = self.answer(ABSTAIN, [], confidence="Low")
        self.assertEqual(self.codes(result, []), ["abstain_without_evidence"])
        self.assertEqual(self.codes(result, ["E1"]), ["abstain_without_evidence", "no_citations"])
        self.assertEqual((result["stance"], result["confidence"]), (ABSTAIN, "Low"))

    def test_abstain_with_evidence_is_not_flagged(self):
        self.assertEqual(self.codes(self.answer(ABSTAIN, ["E1"]), ["E1"]), [])

    def test_a_sponsor_who_abstains_is_flagged(self):
        self.assertEqual(self.codes(self.answer(ABSTAIN, ["E1"]), ["E1"], sponsor=True), ["sponsor_not_strong"])


@override_settings(ANTHROPIC_API_KEY="test-key")
class AbstainSessionApiTests(APITestCase):
    """POST /api/simulations end to end, with a fake Claude that answers Abstain."""

    def test_a_session_reports_the_abstentions(self):
        dana = make_dossier(slug="dana-data")
        make_dossier(slug="eli-east")
        self.client.force_authenticate(user=caller(vote_rules={"bodySize": 2, "majorityThreshold": 2, "quorum": 1}))
        with fake_claude(claude_reply({**CLAUDE_ANSWER, "stance": ABSTAIN})):
            response = self.client.post(reverse("simulation-create"), {
                "agenda": {"title": "Item", "description": "A pause on permits.", "ask": "Approval"},
                "attendance": {"eli-east": "absent"},
            }, format="json")
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        [answer] = body["answers"]
        self.assertEqual(answer["stance"], ABSTAIN)
        self.assertNotIn("abstain_without_evidence", [c["code"] for c in answer["checks"]])
        analysis = body["analysis"]
        self.assertEqual(analysis["abstentions"], {"members": [str(dana.member_id)], "rule": "present"})
        self.assertEqual(analysis["tally"][ABSTAIN], 1)
        self.assertEqual(analysis["goalCount"], 0)
