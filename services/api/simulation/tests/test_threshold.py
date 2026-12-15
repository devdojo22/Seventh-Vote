"""M6: GET /api/simulations/threshold, the Session form's threshold preview (simulation.views.ThresholdView)."""

from django.urls import reverse
from rest_framework.test import APITestCase

from ai.tests.helpers import caller, make_dossier

VOTE_RULES = {"bodySize": 13, "majorityThreshold": 7, "quorum": 7}
DEFER = {"id": "defer", "label": "Defer item", "threshold": {"type": "present_majority"}, "note": "", "verified": True}


class ThresholdTests(APITestCase):
    def get(self, query, vote_rules=VOTE_RULES, user=None):
        self.client.force_authenticate(user=user or caller(vote_rules=vote_rules))
        return self.client.get(reverse("simulation-threshold"), query)

    def test_ordinary_passage_needs_the_workspace_majority_of_seats(self):
        response = self.get({"present": 10})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual((body["ruleId"], body["basis"], body["needed"], body["denominator"]), ("ordinary", "full", 7, 13))
        self.assertEqual(body["label"], "7 of 13")
        self.assertTrue(body["reachable"])

    def test_action_rule_and_recused_counted_as_present(self):
        rules = {**VOTE_RULES, "recusal": "present", "actions": [DEFER]}
        body = self.get({"present": 8, "recused": 2, "actionRule": "defer"}, vote_rules=rules).json()
        self.assertEqual((body["ruleId"], body["needed"], body["denominator"], body["abstentions"]), ("defer", 6, 10, 2))
        self.assertEqual(body["label"], "6 of 10 present")
        self.assertIn("2 recused members counted as present", body["note"])

    def test_without_vote_rules_the_seats_are_the_active_members(self):
        for _ in range(3):
            make_dossier()
        body = self.get({"present": 3}, vote_rules=None).json()
        self.assertEqual((body["needed"], body["denominator"], body["verified"]), (2, 3, False))

    def test_nobody_present_is_unreachable_for_a_present_vote(self):
        body = self.get({"present": 0, "actionRule": "defer"}, vote_rules={**VOTE_RULES, "actions": [DEFER]}).json()
        self.assertEqual((body["label"], body["reachable"]), ("No members present", False))

    def test_bad_input_is_a_400(self):
        for query in ({}, {"present": -1}, {"present": "nine"}, {"present": 9, "recused": -2},
                      {"present": 12, "recused": 2}, {"present": 9, "actionRule": "no-such-rule"}):
            with self.subTest(query=query):
                response = self.get(query)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json()["code"], "validation_error")

    def test_needs_run_rehearsals(self):
        response = self.get({"present": 9}, user=caller(vote_rules=VOTE_RULES, runRehearsals=False))
        self.assertEqual(response.status_code, 403)
