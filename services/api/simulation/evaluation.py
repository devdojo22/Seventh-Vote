"""M5: evaluating the AI's predictions against a past vote, without showing it that vote.

An evaluation has two steps, kept apart so the result of the vote can't reach the prediction:

1. predict(case): asks Claude for every member's stance on a past agenda item, as the simulator would, but blind:
   - Evidence: only key records that certainly happened before the case's cutoff (retrieval.known_before), and
     none containing the case's exclude terms. Quotes, issue positions, profile, style and bloc have no date, so
     none of them can be shown to predate the cutoff, and none are searched.
   - The political style and voice, sent whole on every normal run, are left out for the same reason.
   - Council offices are those held on the meeting date.
   The result (every prediction, the evidence each was made from, the method) is saved to a file before any
   actual vote is read. predict() never reads actual votes.
2. score(predictions, actual): compares the saved predictions with verified actual votes from a separate file.
   Pure and deterministic: the same two files always give the same report.

Scoring uses the Compare panel's rule (voting.compare_votes): a prediction is correct when yes / not yes matches,
so an abstention, actual or predicted, counts like a no. Undecided predictions, predictions that could not be made, members
whose actual vote is missing and members who did not vote are each counted on their own and kept out of the
accuracy, which is correct / (correct + incorrect).
"""

import hashlib
import json
from datetime import date

from django.conf import settings
from django.utils import timezone

from ai.embeddings import DossierEmbedder
from ai.llm import AI_CREDITS_EXHAUSTED, ask_member, failure_reason, member_failure_code
from ai.retrieval import find_evidence
from council.officers import current_offices
from council.simulation_version import council_versions
from crawler.dossiers import voting_habits
from simulation.serializers import AgendaSerializer
from simulation.services import with_sponsor_names
from simulation.voting import ABSTAIN, ACTUAL_VOTES, STANCE_SCORES

FORMAT = 1
CAST = ("yes", "no", "abstain")
NOT_VOTING = ("absent", "recused")

METHOD = (
    "Blind prediction: evidence limited to key records whose dated period ends before the cutoff, excluding any "
    "containing the case's exclude terms; undated dossier text (quotes, issue positions, profile, political style, "
    "voice, bloc) withheld; council offices as of the meeting date. Predictions saved before any actual vote is "
    "read. Scored on yes vs not yes (an abstention counts like a no), as the Compare panel does; undecided, "
    "unavailable predictions, missing actual votes and members not voting are reported separately and left out of "
    "accuracy."
)


class EvaluationError(ValueError):
    """A case, prediction or actual-vote file that can't be used, with a message saying why."""


# ---- inputs

def _date(value, field):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise EvaluationError(f"{field} must be a date (YYYY-MM-DD).") from None


def _terms(value):
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(t, str) and t.strip() for t in value):
        raise EvaluationError("excludeTerms must be a list of non-blank strings.")
    return [t.strip() for t in value]


def parse_case(data):
    """A validated case: {"caseId", "meetingDate", "cutoff" (defaults to the meeting date), "agenda" (as a
    simulation run takes it), "excludeTerms"? [...], "members"? [slug, ...] (defaults to the whole council)}.
    A case holds no actual votes."""
    if not isinstance(data, dict):
        raise EvaluationError("The case must be a JSON object.")
    if "votes" in data or "actual" in data:
        raise EvaluationError("A case must not contain actual votes: keep them in the separate actual-vote file.")
    case_id = data.get("caseId")
    if not isinstance(case_id, str) or not case_id.strip():
        raise EvaluationError("caseId is required.")
    meeting = _date(data.get("meetingDate"), "meetingDate")
    cutoff = _date(data.get("cutoff", data.get("meetingDate")), "cutoff")
    if cutoff > meeting:
        raise EvaluationError("cutoff must be on or before the meeting date.")
    agenda = AgendaSerializer(data=data.get("agenda"))
    if not agenda.is_valid():
        raise EvaluationError(f"agenda: {json.dumps(agenda.errors)}")
    members = data.get("members")
    if members is not None and (not isinstance(members, list) or not all(isinstance(m, str) for m in members)):
        raise EvaluationError("members must be a list of member slugs.")
    return {
        "caseId": case_id.strip(),
        "meetingDate": meeting,
        "cutoff": cutoff,
        "agenda": dict(agenda.validated_data),
        "excludeTerms": _terms(data.get("excludeTerms")),
        "members": members,
    }


def parse_actual(data):
    """Verified actual votes: {"caseId", "verified": true, "source": {"name", "url"}, "votes": {slug: vote}}, each
    vote one of voting.ACTUAL_VOTES. A member left out has no known actual vote."""
    if not isinstance(data, dict):
        raise EvaluationError("The actual-vote file must be a JSON object.")
    if data.get("verified") is not True:
        raise EvaluationError("Only verified actual votes can be scored: set \"verified\": true once the votes are "
                              "checked against the official record.")
    source = data.get("source")
    if not isinstance(source, dict) or not all(isinstance(source.get(k), str) and source[k].strip()
                                               for k in ("name", "url")):
        raise EvaluationError("source must name the official record: {\"name\": ..., \"url\": ...}.")
    votes = data.get("votes")
    if not isinstance(votes, dict) or not votes:
        raise EvaluationError("votes must map member slugs to their actual votes.")
    for slug, vote in votes.items():
        if vote not in ACTUAL_VOTES:
            raise EvaluationError(f"{slug}: vote must be one of {', '.join(ACTUAL_VOTES)}.")
    return {"caseId": data.get("caseId"), "source": {"name": source["name"], "url": source["url"]},
            "votes": dict(votes)}


# ---- step 1: predict (never reads actual votes)

def predicted_vote(stance):
    """As voting.predicted_vote: "Abstain" is a call (scored as not yes), only "Undecided" is no call."""
    if stance == ABSTAIN:
        return "abstain"
    score = STANCE_SCORES[stance]
    return "yes" if score > 0 else "no" if score < 0 else "undecided"


def _piece(label, piece):
    return {"label": label, "kind": piece.kind, "sourceId": piece.source_id, "text": piece.text,
            "sourceName": piece.source_name, "sourceUrl": piece.source_url}


def predict(case, workspace_id, *, dry_run=False):
    """Blind predictions for a parsed case, as a JSON-ready dict to save before scoring. dry_run=True selects the
    evidence but asks Claude nothing (every member "not_asked"), to check a case before paying for it."""
    agenda, sponsor_ids = with_sponsor_names(case["agenda"], workspace_id)
    versions = council_versions(workspace_id)
    if case["members"] is not None:
        wanted = set(case["members"])
        unknown = wanted - {v.dossier.member.slug for v in versions}
        if unknown:
            raise EvaluationError(f"Not active members of this workspace: {', '.join(sorted(unknown))}")
        versions = [v for v in versions if v.dossier.member.slug in wanted]
    offices = current_offices(workspace_id, [str(v.dossier.member_id) for v in versions], on=case["meetingDate"])
    habits = voting_habits(workspace_id, before=case["cutoff"])  # only roll calls before the cutoff

    agenda_text = f"{agenda['title']}. {agenda['description']}"
    agenda_embedding = DossierEmbedder().embed_question(agenda_text)
    predictions, credits_out = [], False
    usage = {"inputTokens": 0, "outputTokens": 0}
    for chosen in versions:
        member_id = str(chosen.dossier.member_id)
        member_offices = tuple(offices.get(member_id, ()))
        pieces = find_evidence(chosen.version, agenda_text, agenda_embedding=agenda_embedding,
                               cutoff=case["cutoff"], exclude_terms=case["excludeTerms"])
        entry = {
            "memberId": member_id,
            "memberSlug": chosen.dossier.member.slug,
            "memberName": chosen.version.name,
            "dossierVersionId": str(chosen.version.pk),
            "versionNo": chosen.version.version_no,
            "basis": chosen.basis,
            "councilOffices": list(member_offices),
            "votingHabit": habits.get(chosen.dossier.member.slug, ""),
            "sponsor": member_id in sponsor_ids,
            "evidence": [_piece(f"E{n}", p) for n, p in enumerate(pieces, start=1)],
        }
        if dry_run:
            entry.update(status="not_asked")
        elif credits_out:
            entry.update(status="unavailable", code=AI_CREDITS_EXHAUSTED,
                         error="Not asked: the AI credits ran out earlier in this evaluation.")
        else:
            try:
                result = ask_member(chosen.version, agenda, pieces, sponsor=entry["sponsor"],
                                    offices=member_offices, habit=entry["votingHabit"], withhold_undated=True)
            except Exception as error:  # noqa: BLE001 - one member's failure is recorded, the others go on
                code = member_failure_code(error)
                credits_out = code == AI_CREDITS_EXHAUSTED
                entry.update(status="unavailable", code=code, error=failure_reason(error))
            else:
                usage["inputTokens"] += result["generation"]["inputTokens"]
                usage["outputTokens"] += result["generation"]["outputTokens"]
                entry.update(
                    status="predicted",
                    stance=result["stance"],
                    confidence=result["confidence"],
                    vote=predicted_vote(result["stance"]),
                    reasoning=result["reasoning"],
                    citations=[c["label"] for c in result["citations"]],
                    checks=result["checks"],
                    generation=result["generation"],
                )
        predictions.append(entry)

    return {
        "format": FORMAT,
        "caseId": case["caseId"],
        "createdAt": timezone.now().isoformat(),
        "workspaceId": str(workspace_id),
        "meetingDate": case["meetingDate"].isoformat(),
        "cutoff": case["cutoff"].isoformat(),
        "agenda": agenda,
        "excludeTerms": case["excludeTerms"],
        "dryRun": dry_run,
        "model": settings.LLM_MODEL,
        "effort": settings.LLM_EFFORT,
        "evidenceCount": settings.SIMULATION_EVIDENCE_COUNT,
        "method": METHOD,
        "usage": usage,
        "predictions": predictions,
    }


def to_json(predictions):
    """The saved form of predict()'s result: stable key order, so the same predictions give the same bytes."""
    return json.dumps(predictions, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---- step 2: score (reads the saved predictions and the actual votes)

RESULTS = ("correct", "incorrect", "undecided", "prediction_unavailable", "actual_unavailable", "not_voting")


def _result(prediction, actual):
    if prediction is None or prediction.get("status") != "predicted":
        return "prediction_unavailable"
    if actual is None:
        return "actual_unavailable"
    if actual in NOT_VOTING:
        return "not_voting"
    # Predictions saved before Abstain was scored have the vote "undecided" for it: the stance says what it was.
    vote = "abstain" if prediction.get("stance") == ABSTAIN else prediction["vote"]
    if vote == "undecided":
        return "undecided"
    return "correct" if (vote == "yes") == (actual == "yes") else "incorrect"


def score(predictions, actual):
    """The evaluation report for saved predictions and parsed actual votes (parse_actual). Every member in either
    file is reported once; the counts and the accuracy follow the module docstring."""
    if predictions.get("format") != FORMAT:
        raise EvaluationError("Not a predictions file made by evaluate_predictions predict.")
    if actual["caseId"] != predictions["caseId"]:
        raise EvaluationError(f"The actual votes are for case {actual['caseId']!r}, the predictions for "
                              f"{predictions['caseId']!r}.")
    if predictions.get("dryRun"):
        raise EvaluationError("A dry run has no predictions to score.")

    by_slug = {p["memberSlug"]: p for p in predictions["predictions"]}
    members, counts = [], {key: 0 for key in RESULTS}
    for slug in sorted(set(by_slug) | set(actual["votes"])):
        prediction, vote = by_slug.get(slug), actual["votes"].get(slug)
        result = _result(prediction, vote)
        counts[result] += 1
        members.append({
            "memberSlug": slug,
            "memberName": prediction["memberName"] if prediction else None,
            "predicted": prediction.get("vote") if prediction else None,
            "stance": prediction.get("stance") if prediction else None,
            "confidence": prediction.get("confidence") if prediction else None,
            "predictionStatus": prediction["status"] if prediction else "not_in_predictions",
            "actual": vote,
            "result": result,
        })

    called = counts["correct"] + counts["incorrect"]
    return {
        "caseId": predictions["caseId"],
        "meetingDate": predictions["meetingDate"],
        "cutoff": predictions["cutoff"],
        "model": predictions["model"],
        "method": predictions["method"],
        "source": actual["source"],
        "summary": {
            "membersEvaluated": len(members),
            "predictionsMade": sum(1 for p in predictions["predictions"] if p.get("status") == "predicted"),
            "called": called,
            **counts,
            "accuracy": round(counts["correct"] / called, 4) if called else None,
        },
        "members": members,
    }
