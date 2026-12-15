import uuid
from django.db import models


class SimulationRun(models.Model):
    """One pitch of an agenda item, to one member (Prep page) or to the whole council (Session page)."""

    class Status(models.TextChoices):
        RUNNING = "running", "Running"
        DONE = "done", "Done"
        # M4: some members answered and some didn't; the answers are kept and the rest are in `failures`.
        PARTIAL = "partial", "Partial"
        FAILED = "failed", "Failed"

    class Kind(models.TextChoices):
        PREP = "prep", "1-on-1 Prep"
        SESSION = "session", "Council session"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace_id = models.UUIDField(db_index=True)
    run_by = models.UUIDField()  # the user who ran it
    created_at = models.DateTimeField(auto_now_add=True)
    agenda = models.JSONField()
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.RUNNING)
    error = models.TextField(blank=True) 
    answers = models.JSONField(default=list)
    vote_rules = models.JSONField(null=True, blank=True)
    # M5: session runs only (not Prep). Who did not vote, {memberId: "absent" | "recused"}, and the server vote
    # analysis (simulation.voting.analyze_session) computed from the answers, attendance and vote_rules.
    attendance = models.JSONField(null=True, blank=True)
    analysis = models.JSONField(null=True, blank=True)
    # Which page made the run. Null ("not recorded") on runs saved before it was recorded whose kind can't be told
    # for certain from what they stored (migration 0004).
    kind = models.CharField(max_length=10, choices=Kind.choices, null=True, blank=True)
    # M4: the members pitched who have no answer, one entry each (simulation.services.member_failure), so that
    # only they are asked again on a retry. Empty when every member answered, and on runs saved before M4.
    failures = models.JSONField(default=list, blank=True)
    # M4: the session's action rule id, kept so a retry can count the vote once every member has answered.
    action_rule = models.CharField(max_length=200, blank=True)
    # M4: when the run last started or finished work (a retry included). Null on runs saved before it.
    updated_at = models.DateTimeField(auto_now=True, null=True)

    class Meta:
        db_table = "simulation_runs"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["workspace_id", "kind", "-created_at"], name="sim_run_ws_kind_created_idx")]

    def __str__(self):
        return f"{self.agenda.get('title', 'Untitled')} ({self.status})"
