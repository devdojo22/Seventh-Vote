"""Evaluate the AI's predictions against a past vote, without showing it that vote (simulation.evaluation).

Step 1, predict: blind predictions from evidence dated before the cutoff, saved to a file. It never reads actual
votes. Each member asked is one real Claude call (the API key must be set), so check the case first with --dry-run,
which selects the evidence and asks nothing.

    python manage.py evaluate_predictions predict --workspace <uuid> --case case.json --out predictions.json --dry-run
    python manage.py evaluate_predictions predict --workspace <uuid> --case case.json --out predictions.json

Step 2, score: the saved predictions against verified actual votes from a separate file. No Claude call, no
database access; the same two files always give the same report.

    python manage.py evaluate_predictions score --predictions predictions.json --actual actual.json --out report.json

case.json:   {"caseId", "meetingDate": "YYYY-MM-DD", "cutoff"?: "YYYY-MM-DD", "agenda": {"title", "description",
              "ask"?, ...}, "excludeTerms"?: ["failed 6-6", ...], "members"?: ["slug", ...]}
actual.json: {"caseId", "verified": true, "source": {"name", "url"}, "votes": {"slug": "yes" | "no" | "abstain" |
              "absent" | "recused"}}

Nothing is written to the database, and an existing --out file is never overwritten.
"""

import json
import uuid
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from simulation import evaluation


def _read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except OSError as error:
        raise CommandError(f"Can't read {path}: {error.strerror}") from None
    except json.JSONDecodeError as error:
        raise CommandError(f"{path} is not valid JSON: {error}") from None


def _write_new(path, text):
    try:
        with Path(path).open("x", encoding="utf-8") as file:
            file.write(text)
    except FileExistsError:
        raise CommandError(f"{path} already exists; choose another --out (saved results are never overwritten).")
    except OSError as error:
        raise CommandError(f"Can't write {path}: {error.strerror}") from None


class Command(BaseCommand):
    help = "Blind AI prediction of a past vote (predict), then scoring against the verified actual votes (score)."

    def add_arguments(self, parser):
        steps = parser.add_subparsers(dest="step", required=True)
        predict = steps.add_parser("predict", help="Blind predictions, saved before any actual vote is read.")
        predict.add_argument("--workspace", required=True)
        predict.add_argument("--case", required=True)
        predict.add_argument("--out", required=True)
        predict.add_argument("--dry-run", action="store_true",
                             help="Select the evidence only; ask Claude nothing.")
        score = steps.add_parser("score", help="Saved predictions against verified actual votes.")
        score.add_argument("--predictions", required=True)
        score.add_argument("--actual", required=True)
        score.add_argument("--out", required=True)

    def handle(self, *args, **options):
        try:
            if options["step"] == "predict":
                self._predict(options)
            else:
                self._score(options)
        except evaluation.EvaluationError as error:
            raise CommandError(str(error)) from None

    def _predict(self, options):
        try:
            workspace_id = str(uuid.UUID(options["workspace"]))
        except ValueError:
            raise CommandError("--workspace must be a workspace UUID.") from None
        case = evaluation.parse_case(_read_json(options["case"]))
        result = evaluation.predict(case, workspace_id, dry_run=options["dry_run"])
        text = evaluation.to_json(result)
        _write_new(options["out"], text)

        statuses = [p["status"] for p in result["predictions"]]
        self.stdout.write(f"{len(statuses)} members, {statuses.count('predicted')} predicted, "
                          f"{statuses.count('unavailable')} unavailable, {statuses.count('not_asked')} not asked.")
        for p in result["predictions"]:
            self.stdout.write(f"  {p['memberSlug']}: {len(p['evidence'])} evidence pieces before the cutoff"
                              + (f", {p['stance']} ({p['confidence']})" if p["status"] == "predicted" else
                                 f", {p['status']}" + (f": {p['error']}" if p.get("error") else "")))
        usage = result["usage"]
        self.stdout.write(f"Claude usage: {usage['inputTokens']} input + {usage['outputTokens']} output tokens "
                          f"({result['model']}).")
        self.stdout.write(self.style.SUCCESS(f"Saved {options['out']} (sha256 {evaluation.sha256(text)})."))

    def _score(self, options):
        path = options["predictions"]
        text = Path(path).read_text(encoding="utf-8") if Path(path).is_file() else None
        if text is None:
            raise CommandError(f"Can't read {path}.")
        try:
            predictions = json.loads(text)
        except json.JSONDecodeError as error:
            raise CommandError(f"{path} is not valid JSON: {error}") from None
        actual = evaluation.parse_actual(_read_json(options["actual"]))
        report = evaluation.score(predictions, actual)
        report["predictionsSha256"] = evaluation.sha256(text)
        _write_new(options["out"], evaluation.to_json(report))

        s = report["summary"]
        accuracy = "none (nothing called)" if s["accuracy"] is None else f"{s['accuracy']:.1%}"
        self.stdout.write(
            f"{s['membersEvaluated']} members, {s['predictionsMade']} predictions: {s['correct']} correct, "
            f"{s['incorrect']} incorrect, {s['undecided']} undecided, {s['prediction_unavailable']} without a "
            f"prediction, {s['actual_unavailable']} without an actual vote, {s['not_voting']} not voting. "
            f"Accuracy {accuracy} of {s['called']} called.")
        self.stdout.write(self.style.SUCCESS(f"Saved {options['out']}."))
