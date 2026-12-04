"""Listing saved simulation runs (GET /api/simulations), newest first, one page at a time.

Always limited to the caller's workspace: `workspace_id` comes from the verified caller, never from the request."""

import uuid

from django.db.models import F, Func, IntegerField, Q
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import ValidationError

from council.models import Dossier
from simulation.models import SimulationRun

DEFAULT_LIMIT = 20
MAX_LIMIT = 50
KINDS = (SimulationRun.Kind.PREP, SimulationRun.Kind.SESSION)


def _answer_count():
    return Func(F("answers"), function="jsonb_array_length", output_field=IntegerField())


def _limit(value):
    if value is None:
        return DEFAULT_LIMIT
    try:
        limit = int(value)
    except ValueError:
        raise ValidationError({"limit": "Must be a whole number."}) from None
    if not 1 <= limit <= MAX_LIMIT:
        raise ValidationError({"limit": f"Must be between 1 and {MAX_LIMIT}."})
    return limit


CURSOR_SEPARATOR = "|"
CURSOR_ERROR = "Must be the `next` value of the previous page."


def _cursor(run):
    """Where the next page starts: just after this run, in the list's (created_at, id) order."""
    return f"{run.created_at.isoformat()}{CURSOR_SEPARATOR}{run.id}"


def _before(value):
    """The rows after a `next` cursor (created_at|id). Runs saved at the same moment are told apart by id, so a
    page boundary between them neither skips nor repeats a run."""
    if value is None:
        return None
    moment_text, separator, run_id = value.partition(CURSOR_SEPARATOR)
    moment = parse_datetime(moment_text)
    if moment is None or moment.tzinfo is None or not separator:
        raise ValidationError({"before": CURSOR_ERROR})
    try:
        run_uuid = uuid.UUID(run_id)
    except ValueError:
        raise ValidationError({"before": CURSOR_ERROR}) from None
    return Q(created_at__lt=moment) | Q(created_at=moment, id__lt=run_uuid)


def _member_id(workspace_id, value):
    """The member UUID for a slug or UUID, only if the member is in this workspace (archived members included,
    so their saved rehearsals stay listable)."""
    if value is None:
        return None
    try:
        lookup = {"member_id": uuid.UUID(value)}
    except ValueError:
        lookup = {"member__slug": value}
    dossier = Dossier.objects.filter(workspace_id=workspace_id, **lookup).first()
    if dossier is None:
        raise ValidationError({"member": f"Not found in this workspace: {value}"})
    return str(dossier.member_id)


def _summary(run):
    """One list row. A one-member run also names its member and their read."""
    answers = run.answers or []
    single = answers[0] if len(answers) == 1 else None
    return {
        "id": str(run.id),
        "kind": run.kind,
        "kindRecorded": run.kind is not None,
        "createdAt": run.created_at,
        "title": run.agenda.get("title", ""),
        "memberCount": len(answers),
        "member": None if single is None else {
            "memberId": single["memberId"],
            "memberName": single["memberName"],
            "memberSlug": single["memberSlug"],
            "versionNo": single["versionNo"],
            "stance": single["stance"],
            "confidence": single["confidence"],
        },
    }


def list_runs(workspace_id, params):
    """{"results": [...], "next": "<cursor after the last row>" | None} for the query parameters:
    kind     "prep" | "session"; "prep" also lists one-member runs whose kind was not recorded
             ("kindRecorded": false), since they read the same as a Prep run
    member   slug or UUID of a member of this workspace: runs where that member answered
    limit    1-50, default 20
    before   the previous page's `next`: only the runs after it
    Only finished runs (status done) are listed."""
    kind = params.get("kind")
    if kind is not None and kind not in KINDS:
        raise ValidationError({"kind": f"Must be one of {', '.join(KINDS)}."})
    limit = _limit(params.get("limit"))
    before = _before(params.get("before"))
    member_id = _member_id(workspace_id, params.get("member"))

    runs = SimulationRun.objects.filter(workspace_id=workspace_id, status=SimulationRun.Status.DONE)
    if kind == SimulationRun.Kind.PREP:
        runs = runs.annotate(answer_count=_answer_count()).filter(
            Q(kind=SimulationRun.Kind.PREP) | Q(kind__isnull=True, answer_count=1)
        )
    elif kind == SimulationRun.Kind.SESSION:
        runs = runs.filter(kind=SimulationRun.Kind.SESSION)
    if member_id is not None:
        runs = runs.filter(answers__contains=[{"memberId": member_id}])
    if before is not None:
        runs = runs.filter(before)

    page = list(runs.order_by("-created_at", "-id")[: limit + 1])
    more = len(page) > limit
    page = page[:limit]
    return {
        "results": [_summary(run) for run in page],
        "next": _cursor(page[-1]) if more else None,
    }
