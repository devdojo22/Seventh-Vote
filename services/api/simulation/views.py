import uuid

from django.conf import settings

from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView
from core.permissions import HasWorkspacePermission
from council.models import Dossier
from simulation.errors import LlmNotConfigured, SimulationFailed
from simulation.models import SimulationRun
from simulation.history import list_runs
from simulation.serializers import AgendaSerializer
from simulation.services import run_simulation
from simulation.snapshot import answers_with_snapshot
from simulation.voting import (
    ACTUAL_VOTES, ORDINARY_ID, Row, action_rules, compare_votes, procedure_of, quorum_of, rule_or_ordinary,
    seat_count_for,
)


def run_to_json(run):
    return {
        "id": str(run.id),
        "kind": run.kind,
        "status": run.status,
        "error": run.error,
        "agenda": run.agenda,
        "answers": answers_with_snapshot(run),
        "voteRules": run.vote_rules,
        "attendance": run.attendance,
        "analysis": run.analysis,
        "createdAt": run.created_at,
    }


def _is_uuid(ref):
    try:
        uuid.UUID(ref)
    except ValueError:
        return False
    return True


def _member_ref(ref):
    """A `members` entry as the frontend names members: the slug, or the member's UUID when it has none."""
    return str(uuid.UUID(ref)) if _is_uuid(ref) else ref


def _member_refs(value):
    """The optional `members` list. Left out (or empty without attendance), the whole council is pitched; with
    attendance, an empty list means nobody is present (see SimulationCreateView.post)."""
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
    """The optional `actionRule`: the id of one of the workspace's action rules, for session runs only. Leaving
    it out means ordinary passage. An unknown id is rejected rather than silently counted as ordinary passage."""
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


class SimulationCreateView(APIView):
    """POST /api/simulations

    {
      "agenda": {"title": "...", "description": "...", "category": "...", "ask": "Approval",
                 "context": {...}},   // optional item details, see simulation.serializers
      "members": ["jerri-green"],     // optional: member slugs (UUIDs for members without one);
                                      // leave out for the whole council
      "attendance": {"joe-b": "recused"},  // optional (M5): members not voting, "absent" or "recused"
      "actionRule": "censure"              // optional (M5): the workspace action type id; default ordinary
    }

    A session run (attendance given, or no members named) also returns the server vote analysis ("analysis":
    threshold, quorum, whip count, outcome, pivotal members, movability). Active members neither pitched nor in
    attendance count as absent; a session with nobody present is counted without calling Claude. A Prep run
    (members named, no attendance) has "analysis": null. Members in the analysis are named by member UUID.

    Needs runRehearsals. Returns the saved run (201) when every member answered.
    Errors use the standard body: 502 simulation_failed (details.runId), 503 llm_not_configured.

    GET /api/simulations?kind=prep&member=jerri-green&limit=20&before=<next>
    The saved runs of the caller's workspace, newest first (see simulation.history.list_runs). Needs viewResults."""

    def get_permissions(self):
        permission = "viewResults" if self.request.method == "GET" else "runRehearsals"
        return [HasWorkspacePermission.of(permission)()]

    def get(self, request):
        return Response(list_runs(request.user.workspace_id, request.query_params))

    def post(self, request):
        agenda_input = AgendaSerializer(data=request.data.get("agenda"))
        if not agenda_input.is_valid():
            raise ValidationError({"agenda": agenda_input.errors})
        agenda = agenda_input.validated_data
        refs = _member_refs(request.data.get("members"))
        attendance_refs = _attendance_refs(request.data.get("attendance"))
        active = Dossier.objects.select_related("member").filter(
            workspace_id=request.user.workspace_id, member__archived_at__isnull=True
        )

        # Checked on every run, not only whole-council ones: a session that names its present members is still
        # counted against the seats (the absent ones are the active members it leaves out).
        vote_rules = request.user.vote_rules
        active_count = active.count()
        if vote_rules and active_count > vote_rules["bodySize"]:
            raise ValidationError({
                "members": f"This workspace has {active_count} active members but {vote_rules['bodySize']} voting "
                "seats. Archive members or update the body size in Workspace settings."
            })

        all_active = list(active)
        found = {d.member.slug for d in all_active} | {str(d.member_id) for d in all_active}
        for field, named in (("members", refs), ("attendance", attendance_refs)):
            missing = set(named or ()) - found
            if missing:
                raise ValidationError({field: f"Not found in this workspace: {', '.join(sorted(missing))}"})
        # Compared as members, not as the refs sent: one list may name a member by slug and the other by UUID.
        if refs and attendance_refs:
            pitched_ids = {d.member_id for d in all_active if _matches(d, refs)}
            if any(_matches(d, attendance_refs) for d in all_active if d.member_id in pitched_ids):
                raise ValidationError({"attendance": "A member can't be both pitched and absent or recused."})

        if refs:
            dossiers = [d for d in all_active if _matches(d, refs)]
        elif refs is not None and attendance_refs is not None:
            # A session that names nobody present: no one is pitched, whatever the attendance lists, so a member
            # the caller didn't know about is counted absent instead of being sent to Claude.
            dossiers = []
        else:
            dossiers = [d for d in all_active if not _matches(d, attendance_refs or {})]

        # A session run: every active member is pitched, absent or recused. A Prep run gets no analysis.
        is_session = attendance_refs is not None or not refs
        action_rule = _action_rule_id(request.data.get("actionRule"), is_session, vote_rules, len(all_active))
        # A session with nobody present still has a result (no quorum, or unreachable), so it needs no pitch.
        if not all_active or (not dossiers and not is_session):
            raise ValidationError({"members": "This workspace has no members to simulate."})
        # Claude is only needed when someone is pitched; a session with nobody present is counted without it.
        if dossiers and not settings.ANTHROPIC_API_KEY:
            raise LlmNotConfigured()

        attendance = None
        if is_session:
            pitched = {d.member_id for d in dossiers}
            attendance = {}
            for d in all_active:
                if d.member_id in pitched:
                    continue
                named = attendance_refs or {}
                attendance[str(d.member_id)] = named.get(d.member.slug) or named.get(str(d.member_id)) or "absent"

        run = run_simulation(
            workspace_id=request.user.workspace_id,
            user_id=request.user.user_id,
            agenda=agenda,
            dossiers=dossiers,
            vote_rules=vote_rules,
            attendance=attendance,
            action_rule=action_rule,
        )
        if run.status != SimulationRun.Status.DONE:
            raise SimulationFailed(run)
        return Response(run_to_json(run), status=status.HTTP_201_CREATED)


class SimulationDetailView(APIView):
    """GET /api/simulations/{id}: a saved run of this workspace. Needs viewResults."""

    permission_classes = [HasWorkspacePermission.of("viewResults")]

    def get(self, request, run_id):
        run = get_object_or_404(SimulationRun, id=run_id, workspace_id=request.user.workspace_id)
        return Response(run_to_json(run))


def _session_rows(run):
    """The run's members as vote rows: present members with their simulated stance, plus attendance."""
    rows = [Row(answer["memberId"], "present", answer["stance"], answer["confidence"]) for answer in run.answers]
    rows += [Row(member_id, participation) for member_id, participation in (run.attendance or {}).items()]
    return rows


def _actual_votes(value, member_ids):
    """`votes`: every member of the run, by member UUID, to one of ACTUAL_VOTES; nothing more, nothing less."""
    if not isinstance(value, dict):
        raise ValidationError({"votes": "Must map each member's UUID to their actual vote."})
    votes = {}
    for ref, vote in value.items():
        if not isinstance(ref, str) or not _is_uuid(ref):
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
    """POST /api/simulations/{id}/comparison  (M5/05)

    {"votes": {"<member uuid>": "yes" | "no" | "abstain" | "absent" | "recused", ...}}  // every session member

    Compares a council session run with the actual vote: per member (match / miss on yes vs not yes, no_call
    for undecided, attendance_changed), the accuracy, and the actual outcome counted under the session's rule
    with the actual attendance. Session-only: computed on request and never saved. Needs viewResults."""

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
