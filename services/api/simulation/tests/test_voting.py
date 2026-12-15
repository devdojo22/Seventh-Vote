"""M5 step 3: the server vote engine (simulation/voting.py). Its results must equal the frontend's math; these
tests pin the rules with small council scenarios."""

from django.test import SimpleTestCase, TestCase

from ai.tests.helpers import DATA_CENTER_MEMBER, make_dossier
from simulation.voting import (
    MemberFacts, Row, action_rules, analyze_session, compare_votes, member_facts, movability, procedure_of,
    quorum_of,
    rule_or_ordinary, seat_count_for, threshold_for,
)

MEMPHIS_RULES = {
    "bodySize": 13, "majorityThreshold": 7, "quorum": 7, "recusal": "excluded", "tieBreak": "fails",
    "actions": [
        {"id": "censure", "label": "Censure of a member", "threshold": {"type": "count", "needed": 9},
         "note": "Rule 49", "verified": True},
        {"id": "defer_drop", "label": "Defer or drop item", "threshold": {"type": "present_majority"},
         "note": "Rule 41", "verified": True},
        {"id": "veto_override", "label": "Veto override",
         "threshold": {"type": "fraction", "numerator": 2, "denominator": 3, "of": "seats"}, "note": "",
         "verified": True},
        {"id": "two_thirds_present", "label": "Two-thirds of those present",
         "threshold": {"type": "fraction", "numerator": 2, "denominator": 3, "of": "present"}, "note": "",
         "verified": True},
        {"id": "consent", "label": "Consent-routed item", "threshold": {"type": "consent"}, "note": "Rule 45",
         "verified": True},
    ],
}


def rows(*stances, confidence="Medium", facts=MemberFacts()):
    """One row per entry: a stance (present), or "absent" / "recused"."""
    out = []
    for i, s in enumerate(stances):
        if s in ("absent", "recused"):
            out.append(Row(f"m{i}", s))
        else:
            out.append(Row(f"m{i}", "present", s, confidence, facts))
    return out


def analyze(stances, action="ordinary", ask_direction="support", vote_rules=MEMPHIS_RULES, **kw):
    session = rows(*stances, **kw)
    seats = seat_count_for(vote_rules, len(session))
    rule = rule_or_ordinary(action_rules(vote_rules, seats), action)
    return analyze_session(session, rule, seats, ask_direction, procedure_of(vote_rules), quorum_of(vote_rules))


class QuorumTests(SimpleTestCase):
    def test_quorum_met_reports_status(self):
        a = analyze([LEAN] * 7 + ["absent"] * 6)
        self.assertEqual(a["quorum"], {"required": 7, "present": 7, "met": True})
        self.assertEqual(a["outcome"], "met")

    def test_below_quorum_cannot_act_even_with_enough_votes(self):
        a = analyze([LEAN] * 6 + ["absent"] * 7, action="defer_drop")
        self.assertEqual(a["quorum"], {"required": 7, "present": 6, "met": False})
        self.assertEqual(a["outcome"], "no_quorum")

    def test_recused_count_toward_quorum_only_when_counted_present(self):
        stances = [LEAN] * 6 + ["recused"] + ["absent"] * 6
        self.assertFalse(analyze(stances)["quorum"]["met"])
        self.assertTrue(analyze(stances, vote_rules={**MEMPHIS_RULES, "recusal": "present"})["quorum"]["met"])

    def test_no_rules_means_no_quorum_check(self):
        a = analyze([LEAN] * 2 + ["absent"] * 11, vote_rules=None)
        self.assertIsNone(a["quorum"])
        self.assertNotEqual(a["outcome"], "no_quorum")


SUPPORT, LEAN, UNDECIDED, AGAINST = "Strong Support", "Lean Support", "Undecided", "Lean Oppose"


class WhipCountTests(SimpleTestCase):
    def test_short_of_seven(self):
        a = analyze([SUPPORT] * 3 + [LEAN] * 2 + [UNDECIDED] * 4 + [AGAINST] * 4)
        self.assertEqual((a["goalCount"], a["target"], a["outcome"]), (5, 7, "short"))
        self.assertEqual(a["threshold"]["label"], "7 of 13")
        self.assertEqual(a["tally"], {"Strong Oppose": 0, "Lean Oppose": 4, "Undecided": 4, "Abstain": 0,
                                      "Lean Support": 2, "Strong Support": 3, "notVoting": 0})
        self.assertEqual(a["breakdown"], {"solid": 3, "persuadable": 10, "counter": 0})

    def test_seven_leaning_yes_passes(self):
        a = analyze([LEAN] * 7 + [AGAINST] * 6)
        self.assertEqual(a["outcome"], "met")

    def test_absent_members_do_not_lower_a_full_membership_threshold(self):
        a = analyze([LEAN] * 6 + ["absent"] * 2 + [AGAINST] * 5)
        self.assertEqual((a["threshold"]["needed"], a["present"], a["notVoting"]), (7, 11, 2))
        self.assertEqual(a["outcome"], "short")

    def test_members_are_ordered_support_first_absent_last(self):
        a = analyze([AGAINST, "absent", SUPPORT, UNDECIDED] + [LEAN] * 9)
        self.assertEqual(a["order"][0], "m2")
        self.assertEqual(a["order"][-1], "m1")


class ThresholdTests(SimpleTestCase):
    def test_each_saved_rule_type(self):
        present = [LEAN] * 10 + ["absent"] * 3
        self.assertEqual(analyze(present, "censure")["threshold"]["needed"], 9)
        self.assertEqual(analyze(present, "veto_override")["threshold"]["needed"], 9)  # 2/3 of 13 seats, rounded up
        self.assertEqual(analyze(present, "two_thirds_present")["threshold"]["label"], "7 of 10 present")
        self.assertEqual(analyze(present, "defer_drop")["threshold"]["label"], "6 of 10 present")
        self.assertEqual(analyze(present, "consent")["outcome"], "consent")

    def test_an_unknown_action_type_uses_ordinary_passage(self):
        self.assertEqual(analyze([LEAN] * 13, "no_such_rule")["rule"]["id"], "ordinary")

    def test_tie_break_on_a_majority_of_those_present(self):
        rule = {"id": "defer_drop", "label": "Defer", "basis": "present", "verified": True, "note": ""}
        needed = lambda tie: threshold_for(rule, 10, 13, procedure={"recusal": "excluded", "tieBreak": tie})  # noqa
        self.assertEqual(needed("fails")["needed"], 6)
        self.assertEqual(needed("passes")["needed"], 5)  # a 5-5 tie passes
        self.assertEqual(needed("chair")["needed"], 6)
        self.assertIn("a tie is decided by the chair", needed("chair")["note"])

    def test_recused_members_counted_as_present_raise_the_bar(self):
        session = [LEAN] * 9 + ["recused"] + ["absent"] * 3
        excluded = analyze(session, "defer_drop")
        present = analyze(session, "defer_drop", vote_rules={**MEMPHIS_RULES, "recusal": "present"})
        self.assertEqual(excluded["threshold"]["label"], "5 of 9 present")
        self.assertEqual(present["threshold"]["label"], "6 of 10 present")
        self.assertIn("1 recused member counted as present", present["threshold"]["note"])

    def test_a_rule_needing_more_votes_than_seats_or_nobody_present_is_unreachable(self):
        rules = {**MEMPHIS_RULES, "actions": [{**MEMPHIS_RULES["actions"][0],
                                               "threshold": {"type": "count", "needed": 14}}]}
        self.assertEqual(analyze([LEAN] * 13, "censure", vote_rules=rules)["outcome"], "unreachable")
        self.assertEqual(analyze(["absent"] * 13, vote_rules=None)["outcome"], "unreachable")
        # With vote rules set, an empty chamber is below quorum, which takes precedence.
        self.assertEqual(analyze(["absent"] * 13)["outcome"], "no_quorum")

    def test_without_saved_rules_the_rules_are_a_working_inference(self):
        rules = action_rules(None, 9)
        self.assertEqual([r["id"] for r in rules], ["ordinary", "defer_drop", "consent"])
        self.assertEqual(rules[0]["needed"], 5)
        self.assertFalse(any(r["verified"] for r in rules))
        self.assertEqual(procedure_of(None), {"recusal": "excluded", "tieBreak": "fails"})


class BlockingTests(SimpleTestCase):
    def test_absent_members_count_toward_blocking_a_full_membership_vote(self):
        # 13 seats, 7 to pass, so 7 to block: 5 opposed + 2 absent.
        a = analyze([AGAINST] * 5 + ["absent"] * 2 + [LEAN] * 6, ask_direction="oppose")
        self.assertEqual((a["target"], a["goalCount"], a["outcome"]), (7, 7, "met"))
        self.assertEqual(a["breakdown"]["solid"], 0)


class WhipSheetTests(SimpleTestCase):
    """analysis["whip"]: groups, counts and the flip path, all from the workspace's threshold."""

    def test_short_of_the_target_the_flip_path_closes_the_gap(self):
        w = analyze([SUPPORT] * 3 + [LEAN] * 2 + [UNDECIDED] * 4 + [AGAINST] * 4)["whip"]
        self.assertEqual((w["target"], w["secured"], w["likely"], w["needed"], w["cushion"]), (7, 3, 5, 2, 0))
        self.assertEqual(w["status"], "short")
        self.assertEqual(w["groups"]["firm"], ["m0", "m1", "m2"])
        self.assertEqual(w["groups"]["leaning"], ["m3", "m4"])
        self.assertEqual(w["flipPath"], ["m5", "m6"])  # undecided before leaning against

    def test_firm_votes_alone_reach_the_target_is_secured(self):
        w = analyze([SUPPORT] * 7 + [AGAINST] * 6)["whip"]
        self.assertEqual((w["status"], w["needed"], w["cushion"], w["flipPath"]), ("secured", 0, 0, []))

    def test_reached_only_with_leaners_is_likely_with_a_cushion(self):
        w = analyze([SUPPORT] * 4 + [LEAN] * 4 + [AGAINST] * 5)["whip"]
        self.assertEqual((w["status"], w["secured"], w["likely"], w["cushion"]), ("likely", 4, 8, 1))

    def test_target_follows_the_workspace_rules_not_a_fixed_seven(self):
        rules = {**MEMPHIS_RULES, "bodySize": 9, "majorityThreshold": 5, "quorum": 5}
        w = analyze([LEAN] * 4 + [UNDECIDED] * 5, vote_rules=rules)["whip"]
        self.assertEqual((w["target"], w["needed"], w["status"]), (5, 1, "short"))
        two_thirds = analyze([LEAN] * 13, "veto_override")["whip"]
        self.assertEqual(two_thirds["target"], 9)

    def test_not_enough_movable_members_is_unreachable(self):
        w = analyze([LEAN] * 5 + ["absent"] * 8)["whip"]
        self.assertEqual((w["needed"], w["flipPath"], w["status"]), (2, [], "unreachable"))
        self.assertEqual(len(w["groups"]["notVoting"]), 8)

    def test_a_rule_needing_more_votes_than_seats_is_unreachable(self):
        rules = {**MEMPHIS_RULES, "actions": [{**MEMPHIS_RULES["actions"][0],
                                               "threshold": {"type": "count", "needed": 14}}]}
        self.assertEqual(analyze([SUPPORT] * 13, "censure", vote_rules=rules)["whip"]["status"], "unreachable")

    def test_blocking_counts_members_who_cannot_vote_yes(self):
        w = analyze([SUPPORT] * 6 + ["absent"] * 2 + [AGAINST] * 5, ask_direction="oppose")["whip"]
        self.assertEqual((w["target"], w["structural"], w["secured"], w["likely"]), (7, 2, 2, 7))
        self.assertEqual(w["status"], "likely")
        self.assertEqual(w["groups"]["leaning"], ["m8", "m9", "m10", "m11", "m12"])  # Lean Oppose, seen as a block
        self.assertEqual(w["groups"]["firmAgainst"], [f"m{i}" for i in range(6)])

    def test_consent_items_have_no_count_to_whip(self):
        w = analyze([UNDECIDED] * 13, "consent")["whip"]
        self.assertEqual((w["status"], w["flipPath"]), ("consent", []))

    def test_flip_path_takes_the_most_movable_first(self):
        session = rows(*[LEAN] * 6, UNDECIDED, UNDECIDED, *[AGAINST] * 5)
        session[6] = Row("m6", "present", UNDECIDED, "High")  # firmer read, harder to move
        session[7] = Row("m7", "present", UNDECIDED, "Low")
        rule = rule_or_ordinary(action_rules(MEMPHIS_RULES, 13), "ordinary")
        w = analyze_session(session, rule, 13, "support", procedure_of(MEMPHIS_RULES))["whip"]
        self.assertEqual(w["groups"]["undecided"], ["m7", "m6"])
        self.assertEqual(w["flipPath"], ["m7"])

    def test_every_member_is_in_exactly_one_group(self):
        session = [SUPPORT, LEAN, UNDECIDED, AGAINST, "Strong Oppose", "absent", "recused"] + [LEAN] * 6
        groups = analyze(session)["whip"]["groups"]
        members = [m for ids in groups.values() for m in ids]
        self.assertEqual(sorted(members), sorted(f"m{i}" for i in range(13)))


class PivotalTests(SimpleTestCase):
    def test_one_vote_short_the_movable_members_are_pivotal(self):
        session = [LEAN] * 6 + [UNDECIDED] * 3 + [AGAINST] * 2 + ["Strong Oppose"] * 2
        a = analyze(session)
        self.assertEqual(a["pivotal"]["mode"], "reach")
        priorities = [c["priority"] for c in a["pivotal"]["candidates"]]
        self.assertEqual(priorities, sorted(priorities, reverse=True))
        self.assertEqual(len(a["pivotal"]["candidates"]), 7)  # every non-supporter present
        self.assertEqual(a["outreach"], ["m6", "m7", "m8"])  # the undecided, most movable

    def test_exactly_at_the_threshold_the_supporters_must_be_held(self):
        a = analyze([LEAN] * 7 + [AGAINST] * 6)
        self.assertEqual(a["pivotal"]["mode"], "hold")
        self.assertEqual({c["memberId"] for c in a["pivotal"]["candidates"]}, {f"m{i}" for i in range(7)})

    def test_far_from_the_threshold_nobody_is_pivotal(self):
        a = analyze([LEAN] * 2 + [AGAINST] * 11)
        self.assertEqual((a["pivotal"]["mode"], a["pivotal"]["candidates"]), ("none", []))

    def test_chairs_break_ties_in_the_ranking(self):
        session = rows(*[LEAN] * 6, UNDECIDED, UNDECIDED, *[AGAINST] * 5)
        chair = MemberFacts(council_offices=("Chairwoman",))
        session[7] = Row("m7", "present", UNDECIDED, "Medium", chair)
        rule = rule_or_ordinary(action_rules(MEMPHIS_RULES, 13), "ordinary")
        a = analyze_session(session, rule, 13, "support", procedure_of(MEMPHIS_RULES))
        self.assertEqual(a["pivotal"]["candidates"][0]["memberId"], "m7")

    def test_leadership_text_alone_is_not_a_council_office(self):
        # The free-text role also describes past and future offices; only the officer terms count.
        for text in ("Council Chair", "none for 2027 (Chairwoman during 2026)", "Chair Emeritus"):
            with self.subTest(text=text):
                self.assertEqual(MemberFacts(leadership_role=text).influence, 0)
        self.assertEqual(MemberFacts(council_offices=("Vice Chairman",)).influence, 2)

    def test_consent_objectors_are_the_least_supportive_first(self):
        a = analyze([SUPPORT, AGAINST, UNDECIDED, "Strong Oppose"] + [LEAN] * 9, "consent")
        self.assertEqual(a["consentObjectors"], ["m3", "m1", "m2"])


class MovabilityTests(SimpleTestCase):
    def test_movability_scores(self):
        undecided = Row("a", "present", UNDECIDED, "Low", MemberFacts())  # thin record: 100 * 1.12, capped
        lean = Row("b", "present", LEAN, "Medium",
                   MemberFacts(key_records=16, mayor_relationship="Cooperative"))  # 72 * .9 * .94 * 1.05
        firm = Row("c", "present", "Strong Oppose", "High",
                   MemberFacts(key_records=11, mayor_relationship="Critic"))  # 35 * .78 * 1.06 * .9
        self.assertEqual([movability(r, "support") for r in (undecided, lean, firm)], [100, 64, 26])

    def test_record_depth_and_mayor_posture(self):
        self.assertEqual(MemberFacts(key_records=4, issue_topics=5, sourced_quotes=2).record_depth, "Strong")
        self.assertEqual(MemberFacts(issue_topics=5, sourced_quotes=1).record_depth, "Moderate")
        self.assertEqual(MemberFacts(mayor_relationship="  Skeptical of the mayor").mayor_posture, "critic")
        self.assertEqual(MemberFacts(mayor_relationship="Mixed").mayor_posture, "independent")

    def test_record_percent_fills_the_bar_at_20(self):
        # Same as the frontend's recordDepth().percent: score / 20, capped at 100.
        self.assertEqual(MemberFacts().record_percent, 0)
        self.assertEqual(MemberFacts(key_records=3).record_percent, 15)
        self.assertEqual(MemberFacts(key_records=4, issue_topics=5, sourced_quotes=2).record_percent, 80)
        self.assertEqual(MemberFacts(key_records=30).record_percent, 100)


class EvidenceGapTests(SimpleTestCase):
    def test_short_only_because_of_members_with_no_evidence_is_flagged(self):
        a = analyze([LEAN] * 2 + [UNDECIDED] * 9 + [AGAINST] * 2, confidence="Low")
        self.assertEqual(a["outcome"], "short")
        self.assertEqual(len(a["evidenceGap"]["members"]), 9)
        self.assertTrue(a["evidenceGap"]["decisive"])

    def test_undecided_with_medium_confidence_is_a_judgement_not_missing_evidence(self):
        a = analyze([LEAN] * 2 + [UNDECIDED] * 9 + [AGAINST] * 2)
        self.assertEqual(a["evidenceGap"], {"members": [], "decisive": False})


class MemberFactsTests(TestCase):
    def test_facts_are_read_from_the_dossier_version(self):
        content = {**DATA_CENTER_MEMBER, "leadership_role": "",
                   "committees": [{"committee": "MLGW", "role": "Chair"}],
                   "mayor_alignment": {"relationship": "Cooperative", "example": ""}}
        facts = member_facts(make_dossier(content).current_version)
        self.assertEqual((facts.key_records, facts.issue_topics, facts.sourced_quotes), (2, 1, 1))
        self.assertEqual((facts.record_depth, facts.mayor_posture, facts.influence), ("Thin", "ally", 2))
        self.assertEqual(facts.leadership_role, "None")

    def test_without_a_relationship_the_posture_comes_from_the_example(self):
        content = {**DATA_CENTER_MEMBER, "mayor_alignment": {"example": "Critic of the budget"}}
        self.assertEqual(member_facts(make_dossier(content).current_version).mayor_posture, "critic")


class CompareVotesTests(SimpleTestCase):
    """M5/05: the projection next to the actual vote, counted under the same rule."""

    def compare(self, stances, actual_votes, action="ordinary", vote_rules=MEMPHIS_RULES):
        session = rows(*stances)
        seats = seat_count_for(vote_rules, len(session))
        rule = rule_or_ordinary(action_rules(vote_rules, seats), action)
        actual = {f"m{i}": vote for i, vote in enumerate(actual_votes)}
        return compare_votes(session, actual, rule, seats, procedure_of(vote_rules), quorum_of(vote_rules))

    def test_every_call_right(self):
        c = self.compare([LEAN] * 7 + [AGAINST] * 6, ["yes"] * 7 + ["no"] * 6)
        self.assertEqual((c["summary"]["matched"], c["summary"]["missed"], c["summary"]["accuracy"]), (13, 0, 1.0))
        self.assertEqual((c["predicted"]["outcome"], c["actual"]["outcome"], c["outcomeMatched"]),
                         ("passes", "passes", True))

    def test_an_abstention_counts_like_a_no(self):
        c = self.compare([LEAN] * 7 + [AGAINST] * 6, ["yes"] * 7 + ["abstain"] * 6)
        self.assertEqual(c["summary"]["missed"], 0)
        self.assertEqual(c["actual"]["abstain"], 6)

    def test_one_miss_can_flip_the_outcome(self):
        c = self.compare([LEAN] * 7 + [AGAINST] * 6, ["no"] + ["yes"] * 6 + ["no"] * 6)
        self.assertEqual(c["members"][0], {"memberId": "m0", "predicted": "yes", "actual": "no", "result": "miss"})
        self.assertEqual(c["summary"]["accuracy"], round(12 / 13, 4))
        self.assertEqual((c["predicted"]["outcome"], c["actual"]["outcome"], c["outcomeMatched"]),
                         ("passes", "fails", False))

    def test_undecided_is_no_call_and_left_out_of_accuracy(self):
        c = self.compare([UNDECIDED] + [LEAN] * 12, ["yes"] * 13)
        self.assertEqual(c["members"][0]["result"], "no_call")
        self.assertEqual((c["summary"]["called"], c["summary"]["noCall"], c["summary"]["accuracy"]), (12, 1, 1.0))

    def test_nobody_called_has_no_accuracy(self):
        c = self.compare([UNDECIDED] * 13, ["yes"] * 13)
        self.assertIsNone(c["summary"]["accuracy"])

    def test_attendance_changes_are_reported_not_scored(self):
        c = self.compare([LEAN, "absent", "absent", "recused"] + [LEAN] * 9,
                         ["absent", "absent", "recused", "recused"] + ["yes"] * 9)
        self.assertEqual([m["result"] for m in c["members"][:4]],
                         ["attendance_changed", "not_voting", "attendance_changed", "not_voting"])
        self.assertEqual((c["summary"]["attendanceChanged"], c["summary"]["called"]), (2, 9))

    def test_actual_outcome_uses_the_actual_attendance(self):
        c = self.compare([LEAN] * 13, ["yes"] * 4 + ["absent"] * 9)
        self.assertEqual((c["actual"]["present"], c["actual"]["outcome"]), (4, "no_quorum"))
        present_rule = self.compare([LEAN] * 13, ["yes"] * 6 + ["no"] * 4 + ["absent"] * 3, "defer_drop")
        self.assertEqual(present_rule["actual"]["threshold"]["needed"], 6)  # majority of the 10 present
        self.assertEqual(present_rule["actual"]["outcome"], "passes")

    def test_consent_item_is_pulled_by_any_actual_no(self):
        c = self.compare([LEAN] * 13, ["yes"] * 12 + ["no"], "consent")
        self.assertEqual((c["predicted"]["outcome"], c["actual"]["outcome"]), ("stays", "pulled"))


NO_QUORUM_RULE = {**MEMPHIS_RULES, "quorum": None}


class ReachabilityTests(SimpleTestCase):
    """M5 fix (from stash@{0}): the outcome, the pivotal analysis and the whip count share one test of whether the
    target can still be reached with this attendance (voting.can_reach), so they never disagree."""

    def assert_agree(self, a):
        pivotal, whip = a["pivotal"], a["whip"]
        if pivotal["mode"] != "none":
            self.assertTrue(pivotal["candidates"], "a pivotal mode always has candidates")
        if a["outcome"] == "unreachable" or whip["status"] == "unreachable":
            self.assertEqual(pivotal, {"mode": "none", "candidates": []})
        if a["outcome"] != "no_quorum" and a["present"]:
            self.assertEqual(a["outcome"] == "unreachable", whip["status"] == "unreachable")

    def test_memphis_censure_with_eight_present_cannot_be_met(self):
        # The M5 audit case, with the Memphis quorum met: censure needs 9 of 13, only 8 are present, all for it.
        a = analyze([SUPPORT] * 8 + ["absent"] * 5, "censure")
        self.assertTrue(a["quorum"]["met"])
        self.assertEqual((a["goalCount"], a["target"], a["outcome"]), (8, 9, "unreachable"))
        self.assertEqual(a["whip"]["status"], "unreachable")
        self.assertEqual(a["pivotal"], {"mode": "none", "candidates": []})
        # With an undecided member among the 8, winning them over still can't reach 9.
        a = analyze([SUPPORT] * 7 + [UNDECIDED] + ["absent"] * 5, "censure")
        self.assertEqual((a["outcome"], a["whip"]["status"], a["pivotal"]["mode"]), ("unreachable",) * 2 + ("none",))
        self.assert_agree(a)

    def test_nobody_is_ranked_for_outreach_when_no_conversation_can_change_the_result(self):
        # M5 D3: the undecided member could come over, but 8 present still can't reach 9.
        a = analyze([SUPPORT] * 7 + [UNDECIDED] + ["absent"] * 5, "censure")
        self.assertEqual((a["outcome"], a["outreach"]), ("unreachable", []))
        # A rule that can't be met at all ranks nobody either.
        a = analyze([UNDECIDED] * 13, vote_rules={**NO_QUORUM_RULE, "bodySize": 13, "majorityThreshold": 14})
        self.assertEqual((a["outcome"], a["outreach"]), ("unreachable", []))
        # Short with everyone present (7 of the 9 needed): the persuadable members are still ranked.
        a = analyze([SUPPORT] * 7 + [UNDECIDED] * 2 + [AGAINST] * 4, "censure")
        self.assertEqual((a["outcome"], a["goalCount"], a["target"]), ("short", 7, 9))
        self.assertEqual(len(a["outreach"]), 3)

    def test_reported_case_six_present_of_thirteen_all_supporting(self):
        # 13 seats, 7 needed of the full council, 6 present and all for it: no present member is left to win over.
        a = analyze([SUPPORT] * 6 + ["absent"] * 7, vote_rules=NO_QUORUM_RULE)
        self.assertEqual((a["goalCount"], a["target"], a["outcome"]), (6, 7, "unreachable"))
        self.assertEqual(a["pivotal"], {"mode": "none", "candidates": []})
        self.assertEqual((a["whip"]["status"], a["whip"]["needed"], a["whip"]["flipPath"]), ("unreachable", 1, []))
        self.assertTrue(a["threshold"]["reachable"])  # the rule itself can be met, just not with 6 present
        self.assertFalse(a["evidenceGap"]["decisive"])
        self.assert_agree(a)

    def test_reported_case_under_the_memphis_quorum_is_no_quorum(self):
        a = analyze([SUPPORT] * 6 + ["absent"] * 7)
        self.assertEqual(a["outcome"], "no_quorum")
        self.assertEqual(a["pivotal"], {"mode": "none", "candidates": []})
        self.assertEqual(a["whip"]["status"], "unreachable")

    def test_one_vote_short_with_a_member_left_to_win(self):
        a = analyze([SUPPORT] * 6 + [UNDECIDED] + ["absent"] * 6, vote_rules=NO_QUORUM_RULE)
        self.assertEqual(a["outcome"], "short")
        self.assertEqual(a["pivotal"]["mode"], "reach")
        self.assertEqual([c["memberId"] for c in a["pivotal"]["candidates"]], ["m6"])
        self.assertEqual((a["whip"]["status"], a["whip"]["flipPath"]), ("short", ["m6"]))
        self.assert_agree(a)

    def test_already_reached_with_everyone_else_absent(self):
        a = analyze([LEAN] * 7 + ["absent"] * 6)
        self.assertEqual((a["outcome"], a["pivotal"]["mode"], a["whip"]["status"]), ("met", "hold", "likely"))
        self.assertEqual(len(a["pivotal"]["candidates"]), 7)
        self.assert_agree(a)

    def test_recused_members_cannot_supply_the_missing_votes(self):
        a = analyze([LEAN] * 6 + ["recused"] * 7, vote_rules=NO_QUORUM_RULE)
        self.assertEqual((a["outcome"], a["whip"]["status"], a["pivotal"]["mode"]), ("unreachable",) * 2 + ("none",))
        # Recused members counted as present don't vote yes either.
        counted = {**NO_QUORUM_RULE, "recusal": "present"}
        a = analyze([LEAN] * 6 + ["recused"] * 7, vote_rules=counted)
        self.assertEqual(a["outcome"], "unreachable")
        self.assert_agree(a)

    def test_other_seat_counts_and_thresholds(self):
        rules = {**NO_QUORUM_RULE, "bodySize": 9, "majorityThreshold": 5}
        a = analyze([SUPPORT] * 4 + ["absent"] * 5, vote_rules=rules)
        self.assertEqual((a["target"], a["outcome"], a["whip"]["status"], a["pivotal"]["mode"]),
                         (5, "unreachable", "unreachable", "none"))
        a = analyze([SUPPORT] * 4 + [AGAINST] + ["absent"] * 4, vote_rules=rules)
        self.assertEqual((a["outcome"], a["whip"]["status"], a["pivotal"]["mode"]), ("short", "short", "reach"))
        # Veto override: 2/3 of 13 seats is 9; 8 present can't reach it.
        a = analyze([SUPPORT] * 8 + ["absent"] * 5, "veto_override", vote_rules=NO_QUORUM_RULE)
        self.assertEqual((a["target"], a["outcome"], a["whip"]["status"]), (9, "unreachable", "unreachable"))

    def test_a_majority_of_those_present_stays_reachable_with_absences(self):
        a = analyze([SUPPORT] * 3 + ["absent"] * 10, "defer_drop", vote_rules=NO_QUORUM_RULE)
        self.assertEqual((a["threshold"]["label"], a["outcome"], a["whip"]["status"]), ("2 of 3 present", "met",
                                                                                         "secured"))

    def test_a_block_made_only_of_absent_seats_has_nobody_to_hold(self):
        # Opposing a 7-of-13 vote with 7 seats empty: the block stands whatever the 6 present do.
        a = analyze(["absent"] * 7 + [SUPPORT] * 6, ask_direction="oppose", vote_rules=NO_QUORUM_RULE)
        self.assertEqual((a["outcome"], a["goalCount"], a["target"]), ("met", 7, 7))
        self.assertEqual(a["pivotal"], {"mode": "none", "candidates": []})
        self.assertEqual(a["whip"]["status"], "secured")

    def test_outcome_pivotal_and_whip_agree_across_attendance_and_rules(self):
        stances = [SUPPORT, LEAN, UNDECIDED, AGAINST, "Strong Oppose"]
        actions = ("ordinary", "defer_drop", "veto_override", "two_thirds_present", "censure")
        checked = 0
        for present in range(1, 14):
            for absent in range(0, 14 - present):
                recused = 13 - present - absent
                for shift in range(len(stances)):
                    session = ([stances[(i + shift) % len(stances)] for i in range(present)]
                               + ["absent"] * absent + ["recused"] * recused)
                    for recusal in ("excluded", "present"):
                        rules = {**NO_QUORUM_RULE, "recusal": recusal}
                        for action in actions:
                            for direction in ("support", "oppose"):
                                with self.subTest(present=present, absent=absent, shift=shift, recusal=recusal,
                                                  action=action, direction=direction):
                                    self.assert_agree(analyze(session, action, direction, vote_rules=rules))
                                    checked += 1
        self.assertGreater(checked, 1000)
