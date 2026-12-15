"""M5 (D2): the vote rules and thresholds the server counts with match the shared, hand-worked cases in
rule_parity.json. The React threshold preview (frontend/src/lib/simulation/rule-parity.test.ts) is checked against
the same file, so the two can't drift apart without one of the two tests failing."""

import json
from pathlib import Path

from django.test import SimpleTestCase

from core.authentication import _vote_rules
from simulation.voting import action_rules, threshold_for

CASES = json.loads((Path(__file__).parent / "rule_parity.json").read_text(encoding="utf-8"))


class RuleParityTests(SimpleTestCase):
    def test_there_are_cases_to_check(self):
        self.assertGreaterEqual(len(CASES["ruleCases"]), 4)
        self.assertGreaterEqual(len(CASES["thresholdCases"]), 15)

    def test_action_rules(self):
        for case in CASES["ruleCases"]:
            with self.subTest(case["name"]):
                # The vote rules reach the count the way they arrive from the auth service: through _vote_rules.
                vote_rules = _vote_rules(case["voteRules"]) if case["voteRules"] is not None else None
                if case["voteRules"] is not None:
                    self.assertIsNotNone(vote_rules)
                self.assertEqual(action_rules(vote_rules, case["seatCount"]), case["expected"])

    def test_thresholds(self):
        for case in CASES["thresholdCases"]:
            with self.subTest(case["name"]):
                threshold = threshold_for(case["rule"], case["present"], case["seats"], recused=case["recused"],
                                          procedure=case["procedure"])
                self.assertEqual(threshold, case["expected"])
