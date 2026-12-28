import uuid

from django.conf import settings
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from core.permissions import HasWorkspacePermission
from core.uuids import is_uuid
from council.models import Dossier
from simulation.errors import LlmNotConfigured, RetryNotAvailable, run_failed
from simulation.history import list_runs
from simulation.models import SimulationRun
from simulation.serializers import AgendaSerializer, ThresholdQuerySerializer
from simulation.services import claim_retry, end_if_cut_off, retry_failed_members, retry_work, run_simulation
from simulation.snapshot import answers_with_snapshot
from simulation.throttles import SimulationRunThrottle
from simulation.voting import (
    ACTUAL_VOTES, ORDINARY_ID, Row, action_rules, compare_votes, procedure_of, quorum_of, rule_or_ordinary,
    seat_count_for, threshold_for,
)


def run_to_json(run):
    return {
        "id": str(run.id),
        "kind": run.kind,
        "status": run.status,
        "error": run.error,
        "agenda": run.agenda,
        "answers": answers_with_snapshot(run),
        "failures": [  # members with no answer, and why
            {key: failure[key] for key in ("memberId", "memberName", "memberSlug", "versionNo", "code", "error")}
            for failure in run.failures or []
        ],
        "voteRules": run.vote_rules,
        "attendance": run.attendance,
        "analysis": run.analysis,
        "createdAt": run.created_at,
    }


def _member_ref(ref):
    """A member's slug, or their UUID when they have no slug."""
    return str(uuid.UUID(ref)) if is_uuid(ref) else ref


def _member_refs(value):
    """The optional `members` list, or None when left out."""
    if value is None:
        return None
    if not isinstance(value, list) or not all(isinstance(ref, str) and ref for ref in value):
        raise ValidationError({"members": "Must be a list of member slugs."})
    return [_member_ref(ref) for ref in value]


NOT_VOTING = ("absent", "recused")


def _attendance_refs(value):
    """The optional `attendance` map, {member ref: "absent" | "recused"}; None when left out."""
    if value is None:
        return None
    if not isinstance(value, dict) or not all(isinstance(k, str) and k and v in NOT_VOTING
                                              for k, v in value.items()):
        raise ValidationError({"attendance": 'Must map member slugs to "absent" or "recused".'})
    return {_member_ref(ref): participation for ref, participation in value.items()}


def _matches(dossier, refs):
    return dossier.member.slug in refs or str(dossier.member_id) in refs


def _action_rule_id(value, is_session, vote_rules, member_count):
    """The optional `actionRule` id (session runs only); ordinary passage when left out. Unknown ids are rejected."""
    if value is None:
        return ORDINARY_ID
    if not is_session:
        raise ValidationError({"actionRule": "Only a session run (attendance, or the whole council) is counted."})
    if not isinstance(value, str) or not value:
        raise ValidationError({"actionRule": "Must be an action type id."})
    known = {rule["id"] for rule in action_rules(vote_rules, seat_count_for(vote_rules, member_count))}
    if value not in known:
        raise ValidationError({"actionRule": f"Not an action type in this workspace: {value}"})
    return value


def _active_dossiers(workspace_id, vote_rules):
    """The dossiers of the workspace's active members. More active members than seats can't be counted."""
    active = list(Dossier.objects.select_related("member").filter(
        workspace_id=workspace_id, member__archived_at__isnull=True
    ))
    if vote_rules and len(active) > vote_rules["bodySize"]:
        raise ValidationError({
            "members": f"This workspace has {len(active)} active members but {vote_rules['bodySize']} voting "
            "seats. Archive members or update the body size in Workspace settings."
        })
    return active


def _check_named(all_active, refs, attendance_refs):
    """Every member named must be active here, and none both pitched and absent or recused."""
    found = {d.member.slug for d in all_active} | {str(d.member_id) for d in all_active}
    for field, named in (("members", refs), ("attendance", attendance_refs)):
        missing = set(named or ()) - found
        if missing:
            raise ValidationError({field: f"Not found in this workspace: {', '.join(sorted(missing))}"})
    # Compared as members: one list may use a slug and the other a UUID.
    if refs and attendance_refs:
        pitched_ids = {d.member_id for d in all_active if _matches(d, refs)}
        if any(_matches(d, attendance_refs) for d in all_active if d.member_id in pitched_ids):
            raise ValidationError({"attendance": "A member can't be both pitched and absent or recused."})


def _pitched(all_active, refs, attendance_refs):
    """The dossiers to ask: the members named, else everyone not absent or recused."""
    if refs:
        return [d for d in all_active if _matches(d, refs)]
    if refs is not None and attendance_refs is not None:
        return []  # a session with nobody present
    return [d for d in all_active if not _matches(d, attendance_refs or {})]


def _attendance(all_active, dossiers, attendance_refs):
    """{memberId: "absent" | "recused"} for every active member not pitched; absent unless named."""
    pitched = {d.member_id for d in dossiers}
    named = attendance_refs or {}
    return {
        str(d.member_id): named.get(d.member.slug) or named.get(str(d.member_id)) or "absent"
        for d in all_active
        if d.member_id not in pitched
    }


class SimulationCreateView(APIView):
    """POST /api/simulations

    {
      "agenda": {"title", "description", "category"?, "ask"?, "context"?},  // see simulation.serializers
      "members": ["jerri-green"],          // optional: slugs (or UUIDs); leave out for the whole council
      "attendance": {"joe-b": "recused"},  // optional: members not voting, "absent" or "recused"
      "actionRule": "censure"              // optional: action type id; default ordinary
    }

    A session run (attendance given, or no members named) also gets the vote "analysis"; a Prep run (members
    named, no attendance) doesn't. Active members not pitched count as absent.

    Returns the saved run (201): "done", or "partial" when some members have no answer (see /retry).
    When no member answered: 502 simulation_failed or 503 ai_credits_exhausted (details.runId).
    503 llm_not_configured when the server has no API key. 429 throttled over the hourly limit
    (simulation.throttles). Needs runRehearsals.

    GET /api/simulations?kind=prep&member=jerri-green&limit=20&before=<next>
    The workspace's saved runs, newest first (simulation.history). Needs viewResults."""

    throttle_classes = [SimulationRunThrottle]

    def get_permissions(self):
        permission = "viewResults" if self.request.method == "GET" else "runRehearsals"
        return [HasWorkspacePermission.of(permission)()]

    def get(self, request):
        return Response(list_runs(request.user.workspace_id, request.query_params))

    def post(self, request):
        agenda_input = AgendaSerializer(data=request.data.get("agenda"))
        if not agenda_input.is_valid():
            raise ValidationError({"agenda": agenda_input.errors})
        refs = _member_refs(request.data.get("members"))
        attendance_refs = _attendance_refs(request.data.get("attendance"))
        vote_rules = request.user.vote_rules
        all_active = _active_dossiers(request.user.workspace_id, vote_rules)
        _check_named(all_active, refs, attendance_refs)
        dossiers = _pitched(all_active, refs, attendance_refs)

        is_session = attendance_refs is not None or not refs
        action_rule = _action_rule_id(request.data.get("actionRule"), is_session, vote_rules, len(all_active))
        if not all_active or (not dossiers and not is_session):
            raise ValidationError({"members": "This workspace has no members to simulate."})
        # Claude is only needed when someone is pitched.
        if dossiers and not settings.ANTHROPIC_API_KEY:
            raise LlmNotConfigured()

        run = run_simulation(
            workspace_id=request.user.workspace_id,
            user_id=request.user.user_id,
            agenda=agenda_input.validated_data,
            dossiers=dossiers,
            vote_rules=vote_rules,
            attendance=_attendance(all_active, dossiers, attendance_refs) if is_session else None,
            action_rule=action_rule,
        )
        if run.status == SimulationRun.Status.FAILED:
            raise run_failed(run)
        return Response(run_to_json(run), status=status.HTTP_201_CREATED)


class ThresholdView(APIView):
    """GET /api/simulations/threshold?present=9&recused=1&actionRule=censure

    The threshold a session with this attendance would be counted against, for the Session form's preview.
    `recused` defaults to 0; no `actionRule` means ordinary passage. Needs runRehearsals."""

    permission_classes = [HasWorkspacePermission.of("runRehearsals")]

    def get(self, request):
        query = ThresholdQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        present, recused = query.validated_data["present"], query.validated_data["recused"]
        vote_rules = request.user.vote_rules
        member_count = Dossier.objects.filter(
            workspace_id=request.user.workspace_id, member__archived_at__isnull=True
        ).count()
        seats = seat_count_for(vote_rules, member_count)
        if present + recused > seats:
            raise ValidationError({"present": f"Present and recused members ({present + recused}) are more than "
                                              f"the {seats} seats."})
        rule_id = _action_rule_id(query.validated_data.get("actionRule"), True, vote_rules, member_count)
        rule = rule_or_ordinary(action_rules(vote_rules, seats), rule_id)
        return Response(threshold_for(rule, present, seats, recused=recused, procedure=procedure_of(vote_rules)))


class SimulationRetryView(APIView):
    """POST /api/simulations/{id}/retry

    Asks again only the members with no answer (or only counts the vote again, when that is what failed) and
    returns the run (200). Same errors as POST /api/simulations, plus 409 retry_not_available when a retry can't
    help or is already running. Needs runRehearsals."""

    permission_classes = [HasWorkspacePermission.of("runRehearsals")]
    throttle_classes = [SimulationRunThrottle]

    def post(self, request, run_id):
        run = get_object_or_404(SimulationRun, id=run_id, workspace_id=request.user.workspace_id)
        if end_if_cut_off(run):
            raise RetryNotAvailable(run.error)
        work = retry_work(run)
        if work is None and run.status != SimulationRun.Status.RUNNING:
            if run.failures:  # only members whose dossier version is gone
                raise RetryNotAvailable(
                    "The members without an answer can't be asked again. Run the session again to count the vote."
                )
            if run.status == SimulationRun.Status.FAILED and run.error:
                raise RetryNotAvailable(run.error)
            raise RetryNotAvailable()
        if work == "ask" and not settings.ANTHROPIC_API_KEY:
            raise LlmNotConfigured()
        if not claim_retry(run.id, run.workspace_id):
            if run.status == SimulationRun.Status.RUNNING:
                raise RetryNotAvailable("This run is already running. Wait for it to finish.")
            raise RetryNotAvailable()
        run.refresh_from_db()
        run = retry_failed_members(run)
        if run.status == SimulationRun.Status.FAILED:
            raise run_failed(run)
        return Response(run_to_json(run))


class SimulationDetailView(APIView):
    """GET /api/simulations/{id}: a saved run of this workspace. Needs viewResults."""

    permission_classes = [HasWorkspacePermission.of("viewResults")]

    def get(self, request, run_id):
        run = get_object_or_404(SimulationRun, id=run_id, workspace_id=request.user.workspace_id)
        return Response(run_to_json(run))


def _session_rows(run):
    """The run's members as vote rows: those who answered, plus attendance."""
    rows = [Row(answer["memberId"], "present", answer["stance"], answer["confidence"]) for answer in run.answers]
    rows += [Row(member_id, participation) for member_id, participation in (run.attendance or {}).items()]
    return rows


def _actual_votes(value, member_ids):
    """`votes`: exactly the run's members, by UUID, each to one of ACTUAL_VOTES."""
    if not isinstance(value, dict):
        raise ValidationError({"votes": "Must map each member's UUID to their actual vote."})
    votes = {}
    for ref, vote in value.items():
        if not is_uuid(ref):
            raise ValidationError({"votes": f"Not a member UUID: {ref}"})
        if vote not in ACTUAL_VOTES:
            raise ValidationError({"votes": f"Vote must be one of {', '.join(ACTUAL_VOTES)}."})
        votes[str(uuid.UUID(ref))] = vote
    missing, unknown = set(member_ids) - set(votes), set(votes) - set(member_ids)
    if unknown:
        raise ValidationError({"votes": f"Not in this session: {', '.join(sorted(unknown))}"})
    if missing:
        raise ValidationError({"votes": f"Enter the actual vote of every member ({len(missing)} missing)."})
    return votes


class SimulationComparisonView(APIView):
    """POST /api/simulations/{id}/comparison

    {"votes": {"<member uuid>": "yes" | "no" | "abstain" | "absent" | "recused", ...}}  // every session member

    Compares a finished session run with the actual vote (voting.compare_votes). Never saved. Needs viewResults."""

    permission_classes = [HasWorkspacePermission.of("viewResults")]

    def post(self, request, run_id):
        run = get_object_or_404(SimulationRun, id=run_id, workspace_id=request.user.workspace_id)
        if run.status != SimulationRun.Status.DONE or run.analysis is None:
            raise ValidationError({"run": "Only a finished council session run can be compared."})
        rows = _session_rows(run)
        votes = _actual_votes(request.data.get("votes"), [r.member_id for r in rows])

        seats = seat_count_for(run.vote_rules, len(rows))
        rule = rule_or_ordinary(action_rules(run.vote_rules, seats), run.analysis["rule"]["id"])
        return Response(compare_votes(
            rows, votes, rule, seats, procedure_of(run.vote_rules), quorum_of(run.vote_rules),
        ))
