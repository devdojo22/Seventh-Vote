"""What a saved simulation answer records about the member and its evidence, so a rehearsal reopens exactly as it
was made, however the dossier changes later.

New answers record it when the run is made (member_snapshot). Answers saved before that are completed when they
are read (answers_with_snapshot), from the dossier version they used: a version is never edited (every save writes
a new one) and review status changes are an append-only log, so the values are the ones from the time of the run.
Nothing is ever written back to a saved run."""

from django.db.models import Prefetch

from council.models import DossierVersion, ReviewStatus, ReviewStatusChange
from council.simulation_version import Basis

# How an answer's snapshot fields (district, basis, dataGaps) were obtained.
RECORDED = "recorded"  # saved with the answer
RECONSTRUCTED = "reconstructed"  # completed on read from the dossier version and its status log
NOT_RECORDED = "not_recorded"  # an older answer whose dossier version can't be read here


def member_snapshot(version, basis, evidence):
    """The snapshot fields saved with a new answer. `evidence` is what find_evidence returned, labelled E1.. in
    that order, as the prompt labelled it."""
    return {
        "district": version.district,
        "basis": str(basis),
        "dataGaps": list(version.data_gaps),
        "retrieved": [
            {"label": f"E{number}", "kind": piece.kind, "sourceId": piece.source_id, "score": piece.score,
             "pinned": piece.pinned}
            for number, piece in enumerate(evidence, start=1)
        ],
    }


def _status_at(version, moment):
    """The version's review status at `moment`, from its status log (newest first)."""
    changes = version.ordered_changes
    for change in changes:
        if change.changed_at <= moment:
            return change.to_status
    # Nothing changed before the moment: the status it had before its first change, or its status now if it
    # never changed.
    return changes[-1].from_status if changes else version.status


def answers_with_snapshot(run):
    """The run's answers, each with "snapshot" (RECORDED, RECONSTRUCTED or NOT_RECORDED) and, for older answers
    when possible, district, basis and dataGaps as they were when the run was made. Reads only."""
    answers = run.answers or []
    missing = {answer["dossierVersionId"] for answer in answers if "basis" not in answer}
    versions = {}
    if missing:
        rows = DossierVersion.objects.filter(pk__in=missing, dossier__workspace_id=run.workspace_id).prefetch_related(
            Prefetch(
                "status_changes",
                queryset=ReviewStatusChange.objects.order_by("-changed_at"),
                to_attr="ordered_changes",
            )
        )
        versions = {str(version.pk): version for version in rows}

    completed = []
    for answer in answers:
        if "basis" in answer:
            completed.append({**answer, "snapshot": RECORDED})
            continue
        version = versions.get(answer["dossierVersionId"])
        if version is None:
            completed.append({**answer, "snapshot": NOT_RECORDED})
            continue
        approved = _status_at(version, run.created_at) == ReviewStatus.APPROVED
        completed.append({
            **answer,
            "district": version.district,
            "basis": str(Basis.APPROVED if approved else Basis.UNREVIEWED),
            "dataGaps": list(version.data_gaps),
            "snapshot": RECONSTRUCTED,
        })
    return completed
