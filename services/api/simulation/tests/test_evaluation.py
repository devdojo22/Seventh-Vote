"""M5: evaluating AI predictions against a past vote without leaking that vote (simulation.evaluation).

Every test that asks Claude uses a mocked Anthropic client (ai.tests.helpers.fake_claude): these tests prove what
the prediction step sends and how results are scored, not how accurate the real model is."""

import datetime
import io
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace

from django.core.management import CommandError, call_command
from django.test import SimpleTestCase, TestCase, override_settings

from ai.llm import ask_member
from ai.retrieval import find_evidence, known_before
from ai.tests.helpers import CLAUDE_ANSWER, claude_reply, fake_claude, make_dossier
from council.models import CouncilOfficer
from council.tests.test_review import WORKSPACE_ID
from simulation import evaluation

D = datetime.date
MEETING = D(2026, 10, 20)

# One member's dossier as it reads after the meeting: the target vote and an account of it are in it.
AFTER_THE_MEETING = {
    "name": "Casey Case",
    "district": "District 4",
    "profile": "PROFILE-TEXT: voted no when Ordinance 5982 failed 6-6.",
    "political_archetype": "Pragmatist",
    "political_style": "STYLE-TEXT: voted no on the moratorium.",
    "voting_bloc": "BLOC-TEXT",
    "voice_description": "VOICE-TEXT: blunt.",
    "issue_positions": [{"topic": "Data centers", "stance": "POSITION-TEXT: opposed the moratorium.",
                         "evidence": "", "sourceName": "", "sourceUrl": ""}],
    "key_records": [
        {"record_type": "procedural_vote", "title": "HOLD-VOTE: data center moratorium held two weeks",
         "outcome": "yes", "date": D(2026, 10, 6), "date_precision": "day", "date_text": "Oct 6, 2026"},
        {"record_type": "vote", "title": "TARGET-VOTE: data center moratorium, third reading", "outcome": "no",
         "date": D(2026, 10, 20), "date_precision": "day", "date_text": "Oct 20, 2026"},
        {"record_type": "statement", "title": "MONTH-RECORD: moratorium remarks", "outcome": "none",
         "date": D(2026, 10, 1), "date_precision": "month", "date_text": "October 2026"},
        {"record_type": "vote", "title": "YEAR-RECORD: utility rate vote", "outcome": "yes",
         "date": D(2025, 1, 1), "date_precision": "year", "date_text": "2025"},
        {"record_type": "vote", "title": "UNDATED-RECORD: zoning vote", "outcome": "yes"},
        {"record_type": "vote", "title": "LATER-ACCOUNT: first reading of the moratorium", "outcome": "yes",
         "description": "The ordinance later failed 6-6.", "date": D(2026, 9, 22), "date_precision": "day"},
    ],
    "quotes": [{"text": "QUOTE-TEXT: I voted no on the moratorium.", "context": ""}],
}

CASE = {
    "caseId": "ord-5982-third-reading",
    "meetingDate": "2026-10-20",
    "agenda": {"title": "Data center moratorium", "description": "Third reading of a 12-month pause on permits.",
               "ask": "Approval"},
    "excludeTerms": ["failed 6-6"],
}

LEAKS = ("TARGET-VOTE", "MONTH-RECORD", "UNDATED-RECORD", "LATER-ACCOUNT", "failed 6-6", "PROFILE-TEXT",
         "STYLE-TEXT", "BLOC-TEXT", "VOICE-TEXT", "POSITION-TEXT", "QUOTE-TEXT")


def record(day, precision):
    return SimpleNamespace(date=day, date_precision=precision)


class CutoffTests(SimpleTestCase):
    def test_a_record_counts_only_when_its_whole_period_ends_before_the_cutoff(self):
        self.assertTrue(known_before(record(D(2026, 10, 19), "day"), MEETING))
        self.assertFalse(known_before(record(D(2026, 10, 20), "day"), MEETING))  # the meeting day itself
        self.assertTrue(known_before(record(D(2026, 9, 1), "month"), MEETING))
        self.assertFalse(known_before(record(D(2026, 10, 1), "month"), MEETING))  # October isn't over
        self.assertTrue(known_before(record(D(2025, 1, 1), "year"), MEETING))
        self.assertFalse(known_before(record(D(2026, 1, 1), "year"), MEETING))
        self.assertFalse(known_before(record(None, "day"), MEETING))
        self.assertFalse(known_before(record(D(2020, 1, 1), "unknown"), MEETING))


@override_settings(ANTHROPIC_API_KEY="test-key")
class BlindPredictionTests(TestCase):
    def setUp(self):
        self.dossier = make_dossier(AFTER_THE_MEETING, slug="casey-case", approve=True)
        self.case = evaluation.parse_case({**CASE, "members": ["casey-case"]})

    def prompt_of(self, create):
        return create.call_args.kwargs["messages"][0]["content"]

    def test_the_target_vote_and_undated_text_never_reach_claude(self):
        with fake_claude() as create:
            result = evaluation.predict(self.case, WORKSPACE_ID)
        prompt = self.prompt_of(create)
        for leak in LEAKS:
            self.assertNotIn(leak, prompt)
        self.assertIn("HOLD-VOTE", prompt)  # known before the meeting: legitimate history
        self.assertIn("YEAR-RECORD", prompt)
        self.assertIn("Political style: withheld for this evaluation", prompt)
        entry = result["predictions"][0]
        self.assertEqual({p["kind"] for p in entry["evidence"]}, {"key_record"})
        self.assertEqual((entry["status"], entry["stance"], entry["vote"]), ("predicted", "Lean Support", "yes"))

    def test_an_earlier_cutoff_keeps_less_history(self):
        case = evaluation.parse_case({**CASE, "members": ["casey-case"], "cutoff": "2026-10-01"})
        with fake_claude() as create:
            evaluation.predict(case, WORKSPACE_ID)
        prompt = self.prompt_of(create)
        self.assertNotIn("HOLD-VOTE", prompt)
        self.assertIn("YEAR-RECORD", prompt)

    def test_normal_simulation_runs_are_unchanged(self):
        version = self.dossier.current_version
        kinds = {p.kind for p in find_evidence(version, "data center moratorium", k=20)}
        self.assertTrue({"quote", "issue_position", "profile"} <= kinds)
        with fake_claude() as create:
            ask_member(version, CASE["agenda"], [])
        self.assertIn("STYLE-TEXT", self.prompt_of(create))
        self.assertIn("VOICE-TEXT", self.prompt_of(create))

    def test_a_member_without_dated_history_is_asked_with_no_evidence(self):
        make_dossier({**AFTER_THE_MEETING, "name": "Nora New", "key_records": []}, slug="nora-new", approve=True)
        case = evaluation.parse_case({**CASE, "members": ["nora-new"]})
        undecided = {**CLAUDE_ANSWER, "stance": "Undecided", "confidence": "Low", "citations": [],
                     "reasoning": "No record on this kind of item."}
        with fake_claude(claude_reply(undecided)) as create:
            result = evaluation.predict(case, WORKSPACE_ID)
        self.assertIn("(no evidence found)", self.prompt_of(create))
        entry = result["predictions"][0]
        self.assertEqual((entry["evidence"], entry["vote"], entry["confidence"]), ([], "undecided", "Low"))

    def test_contradictory_history_before_the_cutoff_is_all_shown(self):
        content = {**AFTER_THE_MEETING, "name": "Mixed Record", "key_records": [
            {"record_type": "vote", "title": "FOR-IT: data center permits", "outcome": "yes",
             "date": D(2026, 3, 3), "date_precision": "day"},
            {"record_type": "vote", "title": "AGAINST-IT: data center permits", "outcome": "no",
             "date": D(2026, 4, 4), "date_precision": "day"},
        ]}
        make_dossier(content, slug="mixed-record", approve=True)
        with fake_claude() as create:
            evaluation.predict(evaluation.parse_case({**CASE, "members": ["mixed-record"]}), WORKSPACE_ID)
        self.assertIn("FOR-IT", self.prompt_of(create))
        self.assertIn("AGAINST-IT", self.prompt_of(create))

    def test_a_failed_member_is_recorded_unavailable_and_the_others_go_on(self):
        make_dossier({**AFTER_THE_MEETING, "name": "Second Member"}, slug="second-member", approve=True)
        case = evaluation.parse_case({**CASE, "members": ["casey-case", "second-member"]})
        with fake_claude() as create:
            create.side_effect = [claude_reply(stop_reason="max_tokens"), claude_reply()]
            result = evaluation.predict(case, WORKSPACE_ID)
        statuses = {p["memberSlug"]: (p["status"], p.get("code")) for p in result["predictions"]}
        self.assertEqual(statuses, {"casey-case": ("unavailable", "ai_invalid_response"),
                                    "second-member": ("predicted", None)})

    def test_council_offices_are_those_held_on_the_meeting_date(self):
        CouncilOfficer.objects.create(workspace_id=WORKSPACE_ID, office="chair", member_id=self.dossier.member_id,
                                      title="Chairwoman", start_date=D(2026, 1, 1), end_date=D(2026, 12, 31),
                                      created_by=self.dossier.member_id)
        with fake_claude() as create:
            result = evaluation.predict(self.case, WORKSPACE_ID)
        self.assertEqual(result["predictions"][0]["councilOffices"], ["Chairwoman"])
        self.assertIn("Council office: Chairwoman", self.prompt_of(create))

    def test_a_dry_run_asks_claude_nothing(self):
        with fake_claude() as create:
            result = evaluation.predict(self.case, WORKSPACE_ID, dry_run=True)
        create.assert_not_called()
        self.assertEqual(result["predictions"][0]["status"], "not_asked")
        self.assertTrue(result["predictions"][0]["evidence"])


class CaseTests(SimpleTestCase):
    def test_a_case_cannot_carry_the_actual_votes(self):
        with self.assertRaisesMessage(evaluation.EvaluationError, "must not contain actual votes"):
            evaluation.parse_case({**CASE, "votes": {"casey-case": "no"}})

    def test_the_cutoff_defaults_to_the_meeting_and_cannot_follow_it(self):
        self.assertEqual(evaluation.parse_case(CASE)["cutoff"], MEETING)
        with self.assertRaisesMessage(evaluation.EvaluationError, "cutoff must be on or before"):
            evaluation.parse_case({**CASE, "cutoff": "2026-10-21"})

    def test_actual_votes_must_be_verified_and_sourced(self):
        good = {"caseId": "c", "verified": True, "source": {"name": "Minutes", "url": "https://x"},
                "votes": {"a": "yes"}}
        self.assertEqual(evaluation.parse_actual(good)["votes"], {"a": "yes"})
        for bad, message in (({**good, "verified": False}, "Only verified"),
                             ({**good, "source": {"name": "Minutes"}}, "source must name"),
                             ({**good, "votes": {"a": "maybe"}}, "vote must be one of")):
            with self.subTest(message=message), self.assertRaisesMessage(evaluation.EvaluationError, message):
                evaluation.parse_actual(bad)


def prediction(slug, vote=None, status="predicted"):
    entry = {"memberSlug": slug, "memberName": slug.title(), "status": status}
    if status == "predicted":
        stance = {"yes": "Lean Support", "no": "Lean Oppose", "undecided": "Undecided"}[vote]
        entry.update(vote=vote, stance=stance, confidence="Medium")
    return entry


PREDICTIONS = {
    "format": 1, "caseId": "c", "meetingDate": "2026-10-20", "cutoff": "2026-10-20", "model": "claude-test",
    "method": evaluation.METHOD, "dryRun": False,
    "predictions": [
        prediction("a", "yes"),        # actual yes: correct
        prediction("b", "no"),         # actual abstain: correct (an abstention counts like a no)
        prediction("c", "yes"),        # actual no: incorrect
        prediction("d", "undecided"),  # actual yes: undecided, not scored
        prediction("e", status="unavailable"),
        prediction("f", "no"),         # no actual vote known
        prediction("g", "yes"),        # actual absent
    ],
}
ACTUAL = {"caseId": "c", "source": {"name": "Minutes", "url": "https://x"},
          "votes": {"a": "yes", "b": "abstain", "c": "no", "d": "yes", "e": "no", "g": "absent", "h": "yes"}}


class ScoreTests(SimpleTestCase):
    def test_each_kind_of_result_is_counted_on_its_own(self):
        report = evaluation.score(PREDICTIONS, ACTUAL)
        results = {m["memberSlug"]: m["result"] for m in report["members"]}
        self.assertEqual(results, {
            "a": "correct", "b": "correct", "c": "incorrect", "d": "undecided", "e": "prediction_unavailable",
            "f": "actual_unavailable", "g": "not_voting", "h": "prediction_unavailable",
        })
        self.assertEqual(report["summary"], {
            "membersEvaluated": 8, "predictionsMade": 6, "called": 3, "correct": 2, "incorrect": 1,
            "undecided": 1, "prediction_unavailable": 2, "actual_unavailable": 1, "not_voting": 1,
            "accuracy": round(2 / 3, 4),
        })
        self.assertEqual(report["source"], ACTUAL["source"])

    def test_scoring_is_reproducible(self):
        first = evaluation.to_json(evaluation.score(PREDICTIONS, ACTUAL))
        self.assertEqual(first, evaluation.to_json(evaluation.score(json.loads(json.dumps(PREDICTIONS)), ACTUAL)))

    def test_an_abstain_prediction_is_scored_as_not_yes_like_the_compare_panel(self):
        self.assertEqual(evaluation.predicted_vote("Abstain"), "abstain")
        abstain = {"memberSlug": "c", "memberName": "C", "status": "predicted", "vote": "abstain",
                   "stance": "Abstain", "confidence": "Medium"}
        # Saved before Abstain was scored: the vote says "undecided", the stance says Abstain.
        older = {**abstain, "memberSlug": "a", "vote": "undecided"}
        report = evaluation.score({**PREDICTIONS, "predictions": [abstain, older]}, ACTUAL)
        results = {m["memberSlug"]: m["result"] for m in report["members"] if m["memberSlug"] in ("a", "c")}
        self.assertEqual(results, {"c": "correct", "a": "incorrect"})  # actual no: correct; actual yes: incorrect

    def test_nothing_called_has_no_accuracy(self):
        only_undecided = {**PREDICTIONS, "predictions": [prediction("d", "undecided")]}
        self.assertIsNone(evaluation.score(only_undecided, ACTUAL)["summary"]["accuracy"])

    def test_mismatched_case_or_dry_run_is_refused(self):
        with self.assertRaisesMessage(evaluation.EvaluationError, "for case"):
            evaluation.score(PREDICTIONS, {**ACTUAL, "caseId": "other"})
        with self.assertRaisesMessage(evaluation.EvaluationError, "dry run"):
            evaluation.score({**PREDICTIONS, "dryRun": True}, ACTUAL)


@override_settings(ANTHROPIC_API_KEY="test-key")
class CommandTests(TestCase):
    """The two steps run as separate commands: predictions are saved to a file before any actual vote is read."""

    def setUp(self):
        make_dossier(AFTER_THE_MEETING, slug="casey-case", approve=True)
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / "case.json").write_text(json.dumps({**CASE, "members": ["casey-case"]}), encoding="utf-8")
        (self.dir / "actual.json").write_text(json.dumps({
            "caseId": CASE["caseId"], "verified": True,
            "source": {"name": "Signed minutes", "url": "https://example.com/minutes"},
            "votes": {"casey-case": "no"},
        }), encoding="utf-8")

    def path(self, name):
        return str(self.dir / name)

    def test_predict_then_score(self):
        with fake_claude():
            call_command("evaluate_predictions", "predict", "--workspace", WORKSPACE_ID, "--case",
                         self.path("case.json"), "--out", self.path("predictions.json"), stdout=io.StringIO())
        saved = (self.dir / "predictions.json").read_text(encoding="utf-8")
        predictions = json.dumps(json.loads(saved)["predictions"])  # the file also records the exclude terms
        for leak in LEAKS:
            self.assertNotIn(leak, predictions)
        call_command("evaluate_predictions", "score", "--predictions", self.path("predictions.json"), "--actual",
                     self.path("actual.json"), "--out", self.path("report.json"), stdout=io.StringIO())
        report = json.loads((self.dir / "report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["members"][0]["result"], "incorrect")  # predicted Lean Support, actually no
        self.assertEqual(report["predictionsSha256"], evaluation.sha256(saved))

    def test_saved_files_are_never_overwritten(self):
        (self.dir / "predictions.json").write_text("{}", encoding="utf-8")
        with fake_claude(), self.assertRaisesMessage(CommandError, "already exists"):
            call_command("evaluate_predictions", "predict", "--workspace", WORKSPACE_ID, "--case",
                         self.path("case.json"), "--out", self.path("predictions.json"), stdout=io.StringIO())
        self.assertEqual((self.dir / "predictions.json").read_text(encoding="utf-8"), "{}")
