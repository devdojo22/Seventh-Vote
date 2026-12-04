"""M5 step 2: the workspace vote rules Django reads from the auth service (/auth/me/access), and keeps with each
simulation run."""

from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from rest_framework.test import APITestCase

from ai.tests.helpers import caller, fake_claude, make_dossier
from core.authentication import _vote_rules

CENSURE = {"id": "censure", "label": "Censure of a member", "threshold": {"type": "count", "needed": 9},
           "note": "Rule 49", "verified": True}
VETO = {"id": "veto_override", "label": "Veto override",
        "threshold": {"type": "fraction", "numerator": 2, "denominator": 3, "of": "seats"},
        "note": "", "verified": False}
DEFER = {"id": "defer_drop", "label": "Defer or drop item", "threshold": {"type": "present_majority"},
         "note": "Rule 41", "verified": True}
CONSENT = {"id": "consent", "label": "Consent-routed item", "threshold": {"type": "consent"},
           "note": "Rule 45", "verified": True}

FULL_RULES = {"bodySize": 13, "majorityThreshold": 7, "quorum": 7,
              "actions": [CENSURE, VETO, DEFER, CONSENT], "recusal": "present", "tieBreak": "chair"}


def with_actions(*actions):
    return {**FULL_RULES, "actions": list(actions)}


class ReadVoteRulesTests(SimpleTestCase):
    def test_full_rules_are_kept_as_sent(self):
        self.assertEqual(_vote_rules(FULL_RULES), FULL_RULES)

    def test_not_set_or_bad_numbers_mean_no_rules(self):
        self.assertIsNone(_vote_rules(None))
        self.assertIsNone(_vote_rules("13"))
        self.assertIsNone(_vote_rules({**FULL_RULES, "bodySize": 0}))
        self.assertIsNone(_vote_rules({**FULL_RULES, "quorum": True}))
        self.assertIsNone(_vote_rules({"bodySize": 13, "majorityThreshold": 7}))

    def test_an_auth_service_without_the_procedure_gives_ordinary_passage_only(self):
        rules = _vote_rules({"bodySize": 9, "majorityThreshold": 5, "quorum": 5})
        self.assertEqual(rules, {"bodySize": 9, "majorityThreshold": 5, "quorum": 5,
                                 "actions": [], "recusal": "excluded", "tieBreak": "fails"})

    def test_unknown_recusal_or_tie_break_falls_back_to_the_default(self):
        rules = _vote_rules({**FULL_RULES, "recusal": "sometimes", "tieBreak": "coin"})
        self.assertEqual((rules["recusal"], rules["tieBreak"]), ("excluded", "fails"))

    def test_malformed_actions_are_dropped_and_good_ones_kept(self):
        bad = [
            "censure",
            {**CENSURE, "id": ""},
            {**CENSURE, "id": "ordinary"},
            {**CENSURE, "label": None},
            {**CENSURE, "threshold": {"type": "count", "needed": 0}},
            {**CENSURE, "threshold": {"type": "count", "needed": True}},
            {**CENSURE, "threshold": {"type": "fraction", "numerator": 4, "denominator": 3, "of": "seats"}},
            {**CENSURE, "threshold": {"type": "fraction", "numerator": 2, "denominator": 3, "of": "everyone"}},
            {**CENSURE, "threshold": {"type": "unanimous"}},
            {**CENSURE, "threshold": None},
        ]
        rules = _vote_rules(with_actions(*bad, CONSENT))
        self.assertEqual(rules["actions"], [CONSENT])

    def test_a_repeated_id_keeps_the_first(self):
        second = {**CENSURE, "threshold": {"type": "count", "needed": 10}}
        self.assertEqual(_vote_rules(with_actions(CENSURE, second))["actions"], [CENSURE])

    def test_actions_keep_only_known_fields_with_defaults(self):
        sent = {"id": "censure", "label": "Censure", "threshold": {"type": "count", "needed": 9, "extra": 1},
                "extra": "dropped"}
        [rule] = _vote_rules(with_actions(sent))["actions"]
        self.assertEqual(rule, {"id": "censure", "label": "Censure", "threshold": {"type": "count", "needed": 9},
                                "note": "", "verified": True})

    def test_actions_that_are_not_a_list_mean_none(self):
        self.assertEqual(_vote_rules({**FULL_RULES, "actions": {"id": "censure"}})["actions"], [])


@override_settings(ANTHROPIC_API_KEY="test-key")
class RunKeepsVoteRulesTests(APITestCase):
    def test_a_run_saves_the_full_rules_it_started_with(self):
        make_dossier(slug="dana-data")
        self.client.force_authenticate(user=caller(vote_rules=_vote_rules(FULL_RULES)))
        agenda = {"title": "Censure motion", "description": "Censure a member.", "category": "Governance",
                  "ask": "Approval"}
        with fake_claude():
            created = self.client.post(reverse("simulation-create"), {"agenda": agenda, "members": ["dana-data"]},
                                       format="json")
        self.assertEqual(created.status_code, 201, created.content)
        self.assertEqual(created.json()["voteRules"], FULL_RULES)

        saved = self.client.get(reverse("simulation-detail", args=[created.json()["id"]]))
        self.assertEqual(saved.json()["voteRules"], FULL_RULES)
