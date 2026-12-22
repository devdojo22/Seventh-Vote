"""What a saved answer records about the member and its evidence, so a rehearsal reopens exactly as it was made.

New answers save it with the run (member_snapshot). Older answers are completed on read (answers_with_snapshot)
from their dossier version, which never changes. Nothing is written back to a saved run."""

from django.db.models import Prefetch

from council.models import DossierVersion, ReviewStatus, ReviewStatusChange
from council.simulation_version import Basis

# How an answer's snapshot fields (district, basis, dataGaps) were obtained.
RECORDED = "recorded"  # saved with the answer
RECONSTRUCTED = "reconstructed"  # completed on read from the dossier version and its status log
NOT_RECORDED = "not_recorded"  # an older answer whose dossier version can't be read here


def member_snapshot(version, basis, evidence):
    """The snapshot fields saved with a new answer; evidence is labelled E1, E2... as in the prompt."""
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
    # No change before the moment: the status before its first change, or its status now.
    return changes[-1].from_status if changes else version.status


def answers_with_snapshot(run):
    """The run's answers, each with "snapshot" set; older answers get district, basis and dataGaps when possible."""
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
