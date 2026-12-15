"""M4/04-05: POST /api/simulations and GET /api/simulations/{id}, with a fake Claude."""

import uuid

from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APITestCase

from ai.tests.helpers import CLAUDE_ANSWER, OTHER_WORKSPACE_ID, caller, claude_reply, fake_claude, make_dossier
from council.models import Member
from simulation.models import SimulationRun

AGENDA = {"title": "Data center moratorium", "description": "A 12-month pause on permits.",
          "category": "Utilities", "ask": "Approval"}
VOTE_RULES = {"bodySize": 13, "majorityThreshold": 7, "quorum": 7}


@override_settings(ANTHROPIC_API_KEY="test-key")
class SimulationCreateTests(APITestCase):
    def post(self, body, user=None):
        self.client.force_authenticate(user=user or caller(vote_rules=VOTE_RULES))
        return self.client.post(reverse("simulation-create"), body, format="json")

    def test_one_member(self):
        dossier = make_dossier(slug="dana-data")
        with fake_claude():
            response = self.post({"agenda": AGENDA, "members": ["dana-data"]})
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["status"], "done")
        self.assertEqual(body["agenda"], AGENDA)
        self.assertEqual(body["voteRules"], VOTE_RULES)
        [answer] = body["answers"]
        self.assertEqual(answer["memberSlug"], "dana-data")
        self.assertEqual(answer["memberId"], str(dossier.member_id))
        self.assertEqual(answer["versionNo"], 1)
        for field in ("stance", "answer", "reasoning"):
            self.assertEqual(answer[field], CLAUDE_ANSWER[field])
        for field in ("confidence", "concerns", "levers", "questions"):
            self.assertEqual(answer[field], CLAUDE_ANSWER[field])
        self.assertEqual(answer["citations"][0]["label"], "E1")
        self.assertEqual(set(answer["citations"][0]), {"label", "kind", "text", "sourceName", "sourceUrl"})

    def test_whole_council(self):
        make_dossier()
        make_dossier()
        make_dossier(workspace_id=OTHER_WORKSPACE_ID)
        with fake_claude() as create:
            response = self.post({"agenda": AGENDA})
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(len(response.json()["answers"]), 2)
        self.assertEqual(create.call_count, 2)

    def test_run_is_saved(self):
        make_dossier(slug="dana-data")
        with fake_claude():
            run_id = self.post({"agenda": AGENDA, "members": ["dana-data"]}).json()["id"]
        run = SimulationRun.objects.get(id=run_id)
        self.assertEqual(run.status, "done")
        self.assertEqual(run.answers[0]["confidence"], "Medium")
        self.assertEqual(run.answers[0]["questions"], CLAUDE_ANSWER["questions"])

    def test_claude_fails(self):
        make_dossier(slug="dana-data")
        with fake_claude(claude_reply(stop_reason="refusal")), self.assertLogs("simulation.services", level="ERROR"):
            response = self.post({"agenda": AGENDA, "members": ["dana-data"]})
        self.assertEqual(response.status_code, 502)
        body = response.json()
        self.assertEqual(body["code"], "simulation_failed")
        self.assertIn("refusal", body["error"])
        run = SimulationRun.objects.get(id=body["details"]["runId"])
        self.assertEqual(run.status, "failed")
        self.assertIn("refusal", run.error)

    def test_bad_requests_save_nothing(self):
        make_dossier(slug="dana-data")
        bodies = {
            "no agenda": {},
            "no title": {"agenda": {"description": "x"}},
            "no description": {"agenda": {"title": "x"}},
            "unknown member": {"agenda": AGENDA, "members": ["nobody"]},
            "other workspace member": {"agenda": AGENDA, "members": ["other-member"]},
        }
        make_dossier(slug="other-member", workspace_id=OTHER_WORKSPACE_ID)
        with fake_claude() as create:
            for name, body in bodies.items():
                with self.subTest(name):
                    self.assertEqual(self.post(body).status_code, 400)
        create.assert_not_called()
        self.assertFalse(SimulationRun.objects.exists())

    # --- M4/05: item context ------------------------------------------------------------------------------

    CONTEXT = {
        "actionType": "Ordinary ordinance",
        "fiscalImpact": "cost",
        "mayorPriority": True,
        "districtImpact": "specific",
        "districts": ["District 1"],
        "committee": "Public Works",
        "committeeChair": "",
    }

    def test_context_is_saved_and_sent_to_claude(self):
        make_dossier(slug="dana-data")
        with fake_claude() as create:
            response = self.post({"agenda": {**AGENDA, "context": self.CONTEXT}, "members": ["dana-data"]})
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()["agenda"]["context"], self.CONTEXT)
        question = create.call_args.kwargs["messages"][0]["content"]
        for line in ("- Fiscal impact: Costs the city money", "- Mayor's priority: Yes",
                     "- District impact: Specific seat(s): District 1", "- Committee referral: Public Works",
                     "- Committee chair: not entered", "- Action type: Ordinary ordinance"):
            self.assertIn(line, question)

    def test_bad_context_is_400(self):
        make_dossier(slug="dana-data")
        bad = {
            "unknown fiscal impact": {"fiscalImpact": "free"},
            "unknown district impact": {"districtImpact": "everywhere"},
            "priority not a boolean": {"mayorPriority": "maybe"},
            "specific without districts": {"districtImpact": "specific"},
            "specific with empty districts": {"districtImpact": "specific", "districts": []},
            "districts without specific": {"districtImpact": "citywide", "districts": ["District 1"]},
            "districts not a list": {"districtImpact": "specific", "districts": "District 1"},
            "committee too long": {"committee": "x" * 301},
        }
        with fake_claude() as create:
            for name, context in bad.items():
                with self.subTest(name):
                    response = self.post({"agenda": {**AGENDA, "context": context}, "members": ["dana-data"]})
                    self.assertEqual(response.status_code, 400, response.content)
                    self.assertIn("context", response.json()["details"]["agenda"])
        create.assert_not_called()
        self.assertFalse(SimulationRun.objects.exists())

    def test_agenda_errors_name_the_field(self):
        make_dossier(slug="dana-data")
        response = self.post({"agenda": {"title": "", "description": "x"}, "members": ["dana-data"]})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["details"]["agenda"]["title"], ["Add an agenda item with a title."])

    def test_more_members_than_seats(self):
        make_dossier()
        make_dossier()
        rules = {"bodySize": 1, "majorityThreshold": 1, "quorum": 1}
        with fake_claude():
            response = self.post({"agenda": AGENDA}, caller(vote_rules=rules))
        self.assertEqual(response.status_code, 400)
        self.assertIn("seats", response.content.decode())

    def test_more_members_than_seats_with_named_members(self):
        make_dossier(slug="dana-data")
        make_dossier()
        rules = {"bodySize": 1, "majorityThreshold": 1, "quorum": 1}
        with fake_claude() as create:
            response = self.post({"agenda": AGENDA, "members": ["dana-data"]}, caller(vote_rules=rules))
        self.assertEqual(response.status_code, 400)
        self.assertIn("seats", response.content.decode())
        create.assert_not_called()

    def test_member_without_slug_by_uuid(self):
        dossier = make_dossier()
        Member.objects.filter(pk=dossier.member_id).update(slug="")
        with fake_claude():
            response = self.post({"agenda": AGENDA, "members": [str(dossier.member_id).upper()]})
        self.assertEqual(response.status_code, 201, response.content)
        [answer] = response.json()["answers"]
        self.assertEqual((answer["memberSlug"], answer["memberId"]), ("", str(dossier.member_id)))

    def test_members_must_be_a_list_of_strings(self):
        make_dossier(slug="dana-data")
        for members in ("dana-data", [1], [""]):
            with self.subTest(members=members):
                self.assertEqual(self.post({"agenda": AGENDA, "members": members}).status_code, 400)

    def test_internal_errors_are_not_returned(self):
        make_dossier(slug="dana-data")
        with fake_claude() as create:
            create.side_effect = ValueError("password=hunter2 at db-internal:5432")
            with self.assertLogs("simulation.services", level="ERROR"):
                response = self.post({"agenda": AGENDA, "members": ["dana-data"]})
        self.assertEqual(response.status_code, 502)
        body = response.json()
        self.assertNotIn("hunter2", response.content.decode())
        self.assertEqual(body["error"], "The simulation failed because of a server error.")
        self.assertEqual(SimulationRun.objects.get(id=body["details"]["runId"]).error, body["error"])

    def test_needs_run_rehearsals(self):
        make_dossier(slug="dana-data")
        response = self.post({"agenda": AGENDA, "members": ["dana-data"]}, caller(runRehearsals=False))
        self.assertEqual(response.status_code, 403)

    def test_needs_login(self):
        response = self.client.post(reverse("simulation-create"), {"agenda": AGENDA}, format="json")
        self.assertEqual(response.status_code, 401)

    @override_settings(ANTHROPIC_API_KEY="")
    def test_no_api_key(self):
        make_dossier(slug="dana-data")
        response = self.post({"agenda": AGENDA, "members": ["dana-data"]})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "llm_not_configured")
        self.assertFalse(SimulationRun.objects.exists())


@override_settings(ANTHROPIC_API_KEY="test-key")
class SessionAnalysisTests(APITestCase):
    """M5: session runs carry the server vote analysis (simulation.voting)."""

    def post(self, body, vote_rules=VOTE_RULES):
        self.client.force_authenticate(user=caller(vote_rules=vote_rules))
        return self.client.post(reverse("simulation-create"), body, format="json")

    def test_prep_run_has_no_analysis(self):
        make_dossier(slug="dana-data")
        make_dossier(slug="eli-east")
        with fake_claude():
            body = self.post({"agenda": AGENDA, "members": ["dana-data"]}).json()
        self.assertIsNone(body["analysis"])
        self.assertIsNone(body["attendance"])

    def test_whole_council_below_quorum(self):
        make_dossier()
        make_dossier()
        with fake_claude():
            response = self.post({"agenda": AGENDA})
        self.assertEqual(response.status_code, 201, response.content)
        analysis = response.json()["analysis"]
        self.assertEqual(analysis["quorum"], {"required": 7, "present": 2, "met": False})
        self.assertEqual(analysis["outcome"], "no_quorum")
        self.assertEqual(analysis["threshold"]["label"], "7 of 13")
        self.assertEqual(analysis["goalCount"], 2)

    def test_attendance_marks_recused_and_the_rest_absent(self):
        dana = make_dossier(slug="dana-data")
        eli = make_dossier(slug="eli-east")
        fay = make_dossier(slug="fay-far")
        with fake_claude() as create:
            response = self.post({"agenda": AGENDA, "members": ["dana-data"], "attendance": {"eli-east": "recused"}})
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(create.call_count, 1)
        body = response.json()
        self.assertEqual(body["attendance"], {str(eli.member_id): "recused", str(fay.member_id): "absent"})
        self.assertEqual(body["analysis"]["present"], 1)
        self.assertEqual(body["analysis"]["notVoting"], 2)
        self.assertEqual(body["analysis"]["order"][0], str(dana.member_id))

    def test_attendance_without_members_pitches_everyone_else(self):
        make_dossier(slug="dana-data")
        make_dossier(slug="eli-east")
        with fake_claude() as create:
            body = self.post({"agenda": AGENDA, "attendance": {"eli-east": "absent"}}).json()
        self.assertEqual(create.call_count, 1)
        self.assertEqual(body["analysis"]["present"], 1)

    def test_whole_council_meets_threshold_with_small_rules(self):
        for _ in range(3):
            make_dossier()
        rules = {"bodySize": 3, "majorityThreshold": 2, "quorum": 2}
        with fake_claude():
            analysis = self.post({"agenda": AGENDA}, vote_rules=rules).json()["analysis"]
        self.assertEqual((analysis["outcome"], analysis["goalCount"], analysis["target"]), ("met", 3, 2))

    def test_oppose_ask_and_action_type_pick_direction_and_rule(self):
        for _ in range(3):
            make_dossier()
        rules = {"bodySize": 3, "majorityThreshold": 2, "quorum": 2,
                 "actions": [{"id": "consent", "label": "Consent", "threshold": {"type": "consent"},
                              "note": "", "verified": True}]}
        # The agenda's actionType is the label Claude reads; the rule is picked by the actionRule id.
        agenda = {**AGENDA, "ask": "Oppose", "context": {"actionType": "Consent"}}
        with fake_claude():
            analysis = self.post({"agenda": agenda, "actionRule": "consent"}, vote_rules=rules).json()["analysis"]
        self.assertEqual(analysis["direction"], "oppose")
        self.assertEqual(analysis["rule"]["id"], "consent")
        self.assertEqual(analysis["outcome"], "consent")

    def test_action_type_label_alone_does_not_pick_a_rule(self):
        for _ in range(3):
            make_dossier()
        agenda = {**AGENDA, "context": {"actionType": "Censure of a member"}}
        with fake_claude():
            analysis = self.post({"agenda": agenda}).json()["analysis"]
        self.assertEqual(analysis["rule"]["id"], "ordinary")

    def test_unknown_action_rule_is_400_and_saves_nothing(self):
        make_dossier(slug="dana-data")
        for body in ({"actionRule": "censure"},  # not in these vote rules
                     {"actionRule": ""},
                     {"actionRule": 7},
                     {"actionRule": "ordinary", "members": ["dana-data"]}):  # a Prep run isn't counted
            with self.subTest(body=body), fake_claude() as create:
                response = self.post({"agenda": AGENDA, **body})
                self.assertEqual(response.status_code, 400, response.content)
                self.assertIn("actionRule", response.json()["details"])
                create.assert_not_called()
        self.assertFalse(SimulationRun.objects.exists())

    def test_inferred_rules_accept_their_ids_before_vote_rules_are_set(self):
        make_dossier()
        with fake_claude():
            analysis = self.post({"agenda": AGENDA, "actionRule": "defer_drop"}, vote_rules=None).json()["analysis"]
        self.assertEqual(analysis["rule"]["id"], "defer_drop")
        self.assertIsNone(analysis["quorum"])

    def test_nobody_present_is_counted_without_calling_claude(self):
        dana = make_dossier(slug="dana-data")
        eli = make_dossier(slug="eli-east")
        with fake_claude() as create:
            response = self.post({"agenda": AGENDA, "attendance": {"dana-data": "absent", "eli-east": "recused"}})
        self.assertEqual(response.status_code, 201, response.content)
        create.assert_not_called()
        body = response.json()
        self.assertEqual(body["answers"], [])
        self.assertEqual(body["attendance"], {str(dana.member_id): "absent", str(eli.member_id): "recused"})
        self.assertEqual((body["analysis"]["present"], body["analysis"]["outcome"]), (0, "no_quorum"))

    def test_movability_for_each_present_member(self):
        dana = make_dossier(slug="dana-data")
        eli = make_dossier(slug="eli-east")
        with fake_claude():
            analysis = self.post({"agenda": AGENDA, "attendance": {"eli-east": "absent"}}).json()["analysis"]
        self.assertEqual(set(analysis["movability"]), {str(dana.member_id)})
        self.assertNotIn(str(eli.member_id), analysis["movability"])
        self.assertTrue(0 <= analysis["movability"][str(dana.member_id)] <= 100)

    def test_bad_attendance_is_400_and_saves_nothing(self):
        make_dossier(slug="dana-data")
        make_dossier(slug="eli-east")
        for attendance, members in (
            ({"eli-east": "late"}, None),
            (["eli-east"], None),
            ({"nobody": "absent"}, None),
            ({"dana-data": "recused"}, ["dana-data"]),
        ):
            with self.subTest(attendance=attendance):
                body = {"agenda": AGENDA, "attendance": attendance}
                if members:
                    body["members"] = members
                with fake_claude():
                    response = self.post(body)
                self.assertEqual(response.status_code, 400, response.content)
                self.assertIn("attendance", response.json()["details"])
        self.assertFalse(SimulationRun.objects.exists())

    def test_detail_returns_the_analysis(self):
        make_dossier()
        with fake_claude():
            run_id = self.post({"agenda": AGENDA}).json()["id"]
        self.client.force_authenticate(user=caller())
        body = self.client.get(reverse("simulation-detail", kwargs={"run_id": run_id})).json()
        self.assertEqual(body["analysis"]["outcome"], "no_quorum")


class SimulationDetailTests(APITestCase):
    def make_run(self, workspace_id):
        return SimulationRun.objects.create(
            workspace_id=workspace_id, run_by=uuid.uuid4(), agenda=AGENDA, status="done",
            # Saved answers always carry their dossier version (simulation.services).
            answers=[{**CLAUDE_ANSWER, "memberSlug": "dana-data", "dossierVersionId": str(uuid.uuid4())}],
        )

    def get(self, run_id, user):
        self.client.force_authenticate(user=user)
        return self.client.get(reverse("simulation-detail", kwargs={"run_id": run_id}))

    def test_get_run(self):
        user = caller()
        run = self.make_run(user.workspace_id)
        response = self.get(run.id, user)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["id"], str(run.id))
        self.assertEqual(response.json()["answers"][0]["levers"], CLAUDE_ANSWER["levers"])

    def test_unknown_or_other_workspace_is_404(self):
        other = self.make_run(OTHER_WORKSPACE_ID)
        for run_id in (uuid.uuid4(), other.id):
            with self.subTest(run_id=run_id):
                self.assertEqual(self.get(run_id, caller()).status_code, 404)

    def test_needs_view_results(self):
        user = caller(viewResults=False)
        run = self.make_run(user.workspace_id)
        self.assertEqual(self.get(run.id, user).status_code, 403)


@override_settings(ANTHROPIC_API_KEY="test-key")
class ComparisonTests(APITestCase):
    """M5/05: POST /api/simulations/{id}/comparison compares a session with the actual vote; saves nothing."""

    RULES = {"bodySize": 3, "majorityThreshold": 2, "quorum": 2}

    def setUp(self):
        self.dana, self.eli, self.fay = (make_dossier(slug=s) for s in ("dana-data", "eli-east", "fay-far"))
        self.client.force_authenticate(user=caller(vote_rules=self.RULES))
        with fake_claude():  # every present member reads Lean Support
            response = self.client.post(reverse("simulation-create"), {
                "agenda": AGENDA, "attendance": {"fay-far": "recused"},
            }, format="json")
        self.run_id = response.json()["id"]

    def compare(self, votes, run_id=None, user=None):
        if user:
            self.client.force_authenticate(user=user)
        url = reverse("simulation-comparison", kwargs={"run_id": run_id or self.run_id})
        return self.client.post(url, {"votes": votes}, format="json")

    def votes(self, dana="yes", eli="yes", fay="recused"):
        return {str(self.dana.member_id): dana, str(self.eli.member_id): eli, str(self.fay.member_id): fay}

    def test_compares_and_saves_nothing(self):
        before = SimulationRun.objects.get(id=self.run_id)
        response = self.compare(self.votes(eli="no"))
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        results = {m["memberId"]: m["result"] for m in body["members"]}
        self.assertEqual(results, {str(self.dana.member_id): "match", str(self.eli.member_id): "miss",
                                   str(self.fay.member_id): "not_voting"})
        self.assertEqual(body["summary"]["accuracy"], 0.5)
        self.assertEqual((body["predicted"]["outcome"], body["actual"]["outcome"]), ("passes", "fails"))
        self.assertFalse(body["outcomeMatched"])
        after = SimulationRun.objects.get(id=self.run_id)
        self.assertEqual((after.analysis, after.answers), (before.analysis, before.answers))
        self.assertEqual(SimulationRun.objects.count(), 1)

    def test_member_uuids_are_case_insensitive(self):
        votes = {k.upper(): v for k, v in self.votes().items()}
        self.assertEqual(self.compare(votes).status_code, 200)

    def test_bad_votes_are_400(self):
        dana = str(self.dana.member_id)
        for name, votes in {
            "not a map": ["yes"],
            "a member missing": {dana: "yes"},
            "an unknown member": {**self.votes(), str(uuid.uuid4()): "yes"},
            "not a uuid": {**self.votes(), "dana-data": "yes"},
            "not a vote": self.votes(dana="maybe"),
        }.items():
            with self.subTest(name):
                response = self.compare(votes)
                self.assertEqual(response.status_code, 400, response.content)
                self.assertIn("votes", response.json()["details"])

    def test_a_prep_run_cannot_be_compared(self):
        with fake_claude():
            prep_id = self.client.post(reverse("simulation-create"), {
                "agenda": AGENDA, "members": ["dana-data"],
            }, format="json").json()["id"]
        response = self.compare({str(self.dana.member_id): "yes"}, run_id=prep_id)
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("run", response.json()["details"])

    def test_other_workspace_is_404_and_needs_view_results(self):
        other = caller(workspace_id=OTHER_WORKSPACE_ID, vote_rules=self.RULES)
        self.assertEqual(self.compare(self.votes(), user=other).status_code, 404)
        self.assertEqual(self.compare(self.votes(), user=caller(viewResults=False)).status_code, 403)
