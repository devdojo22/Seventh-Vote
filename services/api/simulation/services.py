import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import timedelta

from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from ai.embeddings import DossierEmbedder
from ai.llm import (
    AI_CREDITS_EXHAUSTED, SERVER_ERROR, ask_member, failure_code, failure_reason, member_failure_code, out_of_credits,
)
from ai.retrieval import find_evidence
from council.models import Dossier, DossierVersion
from council.officers import current_offices
from council.simulation_version import simulation_version
from crawler.dossiers import voting_habits
from simulation.models import SimulationRun
from simulation.snapshot import member_snapshot
from simulation.sponsors import find_sponsors
from simulation.voting import (
    ASK_DIRECTIONS, ORDINARY_ID, Row, action_rules, analyze_session, member_facts, procedure_of, quorum_of,
    rule_or_ordinary, seat_count_for,
)

logger = logging.getLogger(__name__)

NOT_ASKED_AFTER_CREDITS = "Not asked: the AI credits ran out during this run, so no further members were sent."
VERSION_UNAVAILABLE = "This member's dossier version can no longer be read, so they can't be asked again."
VERSION_UNAVAILABLE_CODE = "version_unavailable"  # no retry can fix it: the session must be run again
COUNT_FAILED = ("Every member answered and the answers are kept, but the vote couldn't be counted. "
                "Retry to count it; no member is asked again.")
COUNT_IMPOSSIBLE = ("A member's dossier version can no longer be read, so this vote can't be counted. "
                    "Run the session again.")
CUT_OFF = "This run was cut off before it finished and has nothing left to retry. Run it again."


class NotAsked(Exception):
    """A member not sent to Claude because the AI credits had already run out in this run."""


@dataclass(frozen=True)
class Pitch:
    """One member to ask, the dossier version to ask from, and the facts saved with the answer."""

    member_id: str
    member_slug: str
    version: DossierVersion
    basis: str
    sponsor: bool
    offices: tuple
    habit: str = ""  # crawler.dossiers.voting_habits


class VersionGone(Exception):
    """An answer's dossier version can no longer be read, so the vote can never be counted."""


def session_analysis(agenda, answers, attendance, vote_rules, action_rule=ORDINARY_ID, *, workspace_id=None):
    """The vote analysis for a session run: the members who answered are present, plus `attendance`
    ({memberId: "absent" | "recused"}). Raises VersionGone when an answer's dossier version can't be read."""
    # A fixed order, so ties in the rankings fall the same way after a retry.
    answers = sorted(answers, key=lambda answer: (answer.get("memberName", ""), answer["memberId"]))
    version_ids = [answer["dossierVersionId"] for answer in answers]
    found = DossierVersion.objects.filter(pk__in=version_ids)
    if workspace_id is not None:
        found = found.filter(dossier__workspace_id=workspace_id)
    versions = {str(version.pk): version for version in found.prefetch_related("key_records", "quotes")}
    if any(version_id not in versions for version_id in version_ids):
        raise VersionGone()
    rows = [
        Row(answer["memberId"], "present", answer["stance"], answer["confidence"],
            member_facts(versions[answer["dossierVersionId"]], answer.get("councilOffices", ())))
        for answer in answers
    ]
    rows += [Row(member_id, participation) for member_id, participation in attendance.items()]
    seats = seat_count_for(vote_rules, len(rows))
    rule = rule_or_ordinary(action_rules(vote_rules, seats), action_rule)
    direction = ASK_DIRECTIONS.get(agenda.get("ask", ""), "support")
    return analyze_session(rows, rule, seats, direction, procedure_of(vote_rules), quorum_of(vote_rules))


def with_sponsor_names(agenda, workspace_id):
    """Returns (`agenda` with "sponsorNames", the set of sponsor member ids), from the active council members
    found to sponsor the item (simulation.sponsors)."""
    members = {
        str(d.member_id): d.member
        for d in Dossier.objects.select_related("member").filter(
            workspace_id=workspace_id, member__archived_at__isnull=True
        )
    }
    council = [(member_id, member.name, member.slug) for member_id, member in members.items()]
    sponsor_ids = find_sponsors(agenda, council)
    names = sorted(members[member_id].name for member_id in sponsor_ids)
    return ({**agenda, "sponsorNames": names} if names else dict(agenda)), set(sponsor_ids)


def _agenda_text(agenda):
    return f"{agenda['title']}. {agenda['description']}"


def _member_fields(pitch):
    return {
        "memberId": pitch.member_id,
        "memberName": pitch.version.name,
        "memberSlug": pitch.member_slug,
        "dossierVersionId": str(pitch.version.pk),
        "versionNo": pitch.version.version_no,
    }


def member_failure(pitch, code, error):
    """One SimulationRun.failures entry: who has no answer, why, and what a retry needs to ask them the same way."""
    return {
        **_member_fields(pitch),
        "basis": pitch.basis,
        "sponsor": pitch.sponsor,
        "councilOffices": list(pitch.offices),
        "votingHabit": pitch.habit,
        "code": code,
        "error": error,
    }


def _answer(pitch, evidence, result):
    return {
        **_member_fields(pitch),
        **result,
        **member_snapshot(pitch.version, pitch.basis, evidence),
        "councilOffices": list(pitch.offices),
        "votingHabit": pitch.habit,
    }


def ask_members(pitches, agenda, *, deadline, run_id):
    """Asks every pitch in parallel and returns (answers, failures), in the pitches' order. One member's failure
    doesn't stop the others. Once the AI credits run out, members not yet sent are recorded as failures."""
    agenda_embedding = DossierEmbedder().embed_question(_agenda_text(agenda))
    # `failed` holds (pitch index, failure), to return the failures in the pitches' order.
    answers, failed, asked = [], [], []
    for index, pitch in enumerate(pitches):
        try:
            evidence = find_evidence(
                pitch.version, _agenda_text(agenda), agenda_embedding=agenda_embedding,
                topic=agenda.get("categoryId"), diverse=settings.SIMULATION_EVIDENCE_MMR,
            )
        except Exception:
            logger.exception("Simulation run %s: evidence search failed for member %s", run_id, pitch.member_id)
            failed.append((index, member_failure(pitch, SERVER_ERROR, failure_reason(None))))
            continue
        asked.append((index, pitch, evidence))

    credits_gone = threading.Event()

    def ask(item):
        _, pitch, evidence = item
        if credits_gone.is_set():
            return NotAsked()
        try:
            return ask_member(pitch.version, agenda, evidence, deadline=deadline, sponsor=pitch.sponsor,
                              offices=pitch.offices, habit=pitch.habit)
        except Exception as error:  # recorded below, per member
            if out_of_credits(error):
                credits_gone.set()
            return error

    outcomes = []
    if asked:
        with ThreadPoolExecutor(max_workers=settings.SIMULATION_MAX_WORKERS) as pool:
            outcomes = list(pool.map(ask, asked))

    for (index, pitch, evidence), outcome in zip(asked, outcomes):
        if isinstance(outcome, NotAsked):
            logger.warning("Simulation run %s: member %s not asked, AI credits exhausted", run_id, pitch.member_id)
            failed.append((index, member_failure(pitch, AI_CREDITS_EXHAUSTED, NOT_ASKED_AFTER_CREDITS)))
        elif isinstance(outcome, Exception):
            logger.error("Simulation run %s: member %s failed", run_id, pitch.member_id, exc_info=outcome)
            failed.append((index, member_failure(pitch, member_failure_code(outcome), failure_reason(outcome))))
        else:
            answers.append(_answer(pitch, evidence, outcome))
    return answers, [failure for _, failure in sorted(failed, key=lambda item: item[0])]


def finish_run(run, answers, failures):
    """Sets the run's answers, failures, status and error (doesn't save):
    - every member answered: done, and a session run gets its vote analysis
      (partial with no failures if the count fails, so a retry only counts again; failed if it never can);
    - some answered: partial, and a session isn't counted until the rest answer;
    - none answered: failed.
    `run.failure_code` (not saved) tells the view which error to return."""
    run.answers, run.failures = answers, failures
    credits = any(failure["code"] == AI_CREDITS_EXHAUSTED for failure in failures)
    run.failure_code = AI_CREDITS_EXHAUSTED if credits else None
    run.analysis = None
    if not failures:
        run.status, run.error = SimulationRun.Status.DONE, ""
        if run.attendance is not None:
            try:
                run.analysis = session_analysis(
                    run.agenda, answers, run.attendance, run.vote_rules, run.action_rule or ORDINARY_ID,
                    workspace_id=run.workspace_id,
                )
            except VersionGone:
                logger.warning("Simulation run %s: an answer's dossier version is gone; not counted", run.id)
                run.status, run.error = SimulationRun.Status.FAILED, COUNT_IMPOSSIBLE
            except Exception:
                logger.exception("Simulation run %s: the vote count failed", run.id)
                run.status, run.error = SimulationRun.Status.PARTIAL, COUNT_FAILED
        return run
    # The credits message comes first: nothing else can be fixed until credits are added.
    credit_reasons = [f["error"] for f in failures
                      if f["code"] == AI_CREDITS_EXHAUSTED and f["error"] != NOT_ASKED_AFTER_CREDITS]
    reason = credit_reasons[0] if credit_reasons else failures[0]["error"]
    if answers:
        run.status = SimulationRun.Status.PARTIAL
        # Don't offer a retry when no retry can help.
        next_step = ("run it again to ask them" if all(is_final_failure(f) for f in failures)
                     else "retry the members without one")
        run.error = (f"{len(failures)} of {len(answers) + len(failures)} members have no answer. {reason} "
                     f"The answers already made are kept; {next_step}.")
    else:
        run.status, run.error = SimulationRun.Status.FAILED, reason
    return run


def run_simulation(*, workspace_id, user_id, agenda, dossiers, vote_rules=None, attendance=None,
                   action_rule=ORDINARY_ID):
    """Pitches `agenda` to every dossier in `dossiers` and saves the run with the answers.
    `attendance` ({memberId: "absent" | "recused"}) marks a session run, which also gets the vote analysis under
    `action_rule`; leave it None for a Prep run. A session with nobody present is counted without Claude.
    Every Claude call ends within SIMULATION_TIMEOUT_SECONDS, so the run is always saved."""
    deadline = time.monotonic() + settings.SIMULATION_TIMEOUT_SECONDS
    kind = SimulationRun.Kind.SESSION if attendance is not None else SimulationRun.Kind.PREP
    # Saved first, so anything that goes wrong below is saved as a failed run.
    run = SimulationRun.objects.create(
        workspace_id=workspace_id, run_by=user_id, agenda=agenda, vote_rules=vote_rules, attendance=attendance,
        kind=kind, action_rule=action_rule if attendance is not None else "",
    )

    try:
        agenda, sponsor_ids = with_sponsor_names(agenda, workspace_id)
        run.agenda = agenda
        answers, failures = [], []
        if dossiers:
            offices = current_offices(workspace_id, [d.member_id for d in dossiers])
            habits = voting_habits(workspace_id)
            pitches = []
            for dossier in dossiers:
                chosen = simulation_version(dossier)
                member_id = str(dossier.member_id)
                pitches.append(Pitch(
                    member_id=member_id, member_slug=dossier.member.slug, version=chosen.version,
                    basis=str(chosen.basis), sponsor=member_id in sponsor_ids,
                    offices=tuple(offices.get(member_id, ())), habit=habits.get(dossier.member.slug, ""),
                ))
            answers, failures = ask_members(pitches, agenda, deadline=deadline, run_id=run.id)
        finish_run(run, answers, failures)
    except Exception as error:
        logger.exception("Simulation run %s failed", run.id)
        run.status = SimulationRun.Status.FAILED
        run.error = failure_reason(error)
        run.failure_code = failure_code(error)  # not saved: for the view's error

    run.save()
    return run


# A run still "running" this long after it started was cut off (the worker died), so it can be retried.
STALE_RUNNING = timedelta(seconds=settings.SIMULATION_TIMEOUT_SECONDS + 60)


def is_final_failure(failure):
    """A failure no retry can fix: the member's dossier version is gone (older runs: matched by message)."""
    return failure["code"] == VERSION_UNAVAILABLE_CODE or failure["error"] == VERSION_UNAVAILABLE


def retry_work(run):
    """What a retry would do: "ask" the failed members again, "count" a session whose members all answered but
    whose vote couldn't be counted, or None."""
    if any(not is_final_failure(failure) for failure in run.failures):
        return "ask"
    counting = run.status == SimulationRun.Status.PARTIAL or (
        run.status == SimulationRun.Status.RUNNING and bool(run.answers)
    )
    if not run.failures and counting and run.attendance is not None and run.analysis is None:
        return "count"
    return None


def _stale_running(now):
    """Runs left "running" by a worker that died (and old ones without updated_at)."""
    return Q(status=SimulationRun.Status.RUNNING) & (
        Q(updated_at__isnull=True) | Q(updated_at__lt=now - STALE_RUNNING)
    )


def end_if_cut_off(run):
    """Marks a cut-off run as failed when a retry has nothing to do for it, so it doesn't stay "running" forever.
    Returns whether it was marked."""
    if run.status != SimulationRun.Status.RUNNING or retry_work(run) is not None:
        return False
    now = timezone.now()
    ended = SimulationRun.objects.filter(_stale_running(now), id=run.id).update(
        status=SimulationRun.Status.FAILED, error=CUT_OFF, updated_at=now
    )
    if ended:
        run.refresh_from_db()
    return bool(ended)


def claim_retry(run_id, workspace_id):
    """Marks the run "running" again if a retry has work to do and nothing else is on it. One UPDATE, so two
    retries sent at once can't both run. Returns whether it was claimed."""
    now = timezone.now()
    has_work = ~Q(failures=[]) | (
        Q(failures=[], analysis__isnull=True, attendance__isnull=False)
        & (Q(status=SimulationRun.Status.PARTIAL) | (Q(status=SimulationRun.Status.RUNNING) & ~Q(answers=[])))
    )
    return bool(
        SimulationRun.objects.filter(id=run_id, workspace_id=workspace_id)
        .filter(has_work)
        .filter(Q(status__in=[SimulationRun.Status.PARTIAL, SimulationRun.Status.FAILED]) | _stale_running(now))
        .update(status=SimulationRun.Status.RUNNING, updated_at=now)
    )


def retry_failed_members(run):
    """Asks again only the failed members, exactly as the run first asked them; kept answers stay as they are.
    With no failures, the session is only counted again. If anything goes wrong, the run is put back as it was
    (never left "running"), so it can be retried again. Saves and returns the run."""
    deadline = time.monotonic() + settings.SIMULATION_TIMEOUT_SECONDS
    has_answers_or_counts = run.answers or not run.failures
    previous_status = SimulationRun.Status.PARTIAL if has_answers_or_counts else SimulationRun.Status.FAILED
    kept_answers, kept_failures, kept_analysis = list(run.answers), list(run.failures), run.analysis

    try:
        versions = {
            str(version.pk): version
            for version in DossierVersion.objects.filter(
                pk__in=[f["dossierVersionId"] for f in kept_failures], dossier__workspace_id=run.workspace_id
            )
        }
        pitches, unavailable = [], []
        for failure in kept_failures:
            if is_final_failure(failure):
                unavailable.append({**failure, "code": VERSION_UNAVAILABLE_CODE})
                continue
            version = versions.get(failure["dossierVersionId"])
            if version is None:
                unavailable.append({**failure, "code": VERSION_UNAVAILABLE_CODE, "error": VERSION_UNAVAILABLE})
                continue
            pitches.append(Pitch(
                member_id=failure["memberId"], member_slug=failure["memberSlug"], version=version,
                basis=failure["basis"], sponsor=failure["sponsor"],
                offices=tuple(failure.get("councilOffices", ())), habit=failure.get("votingHabit", ""),
            ))
        answers, failures = ask_members(pitches, run.agenda, deadline=deadline, run_id=run.id) if pitches else ([], [])
        finish_run(run, [*kept_answers, *answers], [*unavailable, *failures])
    except Exception as error:
        logger.exception("Simulation run %s: retry failed", run.id)
        run.answers, run.failures, run.analysis = kept_answers, kept_failures, kept_analysis
        run.status = previous_status
        run.error = failure_reason(error)
        run.failure_code = failure_code(error)

    run.save()
    return run
