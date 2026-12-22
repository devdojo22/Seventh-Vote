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
    ASK_DIRECTIONS, ORDINARY_ID, Row, action_rules, analyze_session, member_facts, procedure_of, quorum_of, rule_or_ordinary,
    seat_count_for,
)

logger = logging.getLogger(__name__)

NOT_ASKED_AFTER_CREDITS = "Not asked: the AI credits ran out during this run, so no further members were sent."
VERSION_UNAVAILABLE = "This member's dossier version can no longer be read, so they can't be asked again."
# A failure no retry can fix: the member's dossier version is gone. The session must be run again to be counted.
VERSION_UNAVAILABLE_CODE = "version_unavailable"
COUNT_FAILED = ("Every member answered and the answers are kept, but the vote couldn't be counted. "
                "Retry to count it; no member is asked again.")
COUNT_IMPOSSIBLE = ("A member's dossier version can no longer be read, so this vote can't be counted. "
                    "Run the session again.")
CUT_OFF = "This run was cut off before it finished and has nothing left to retry. Run it again."


class NotAsked(Exception):
    """A member who was not sent to Claude because the AI credits had already run out in this run."""


@dataclass(frozen=True)
class Pitch:
    """One member to ask: the dossier version they are asked from, and the facts recorded with their answer."""

    member_id: str
    member_slug: str
    version: DossierVersion
    basis: str
    sponsor: bool
    offices: tuple
    habit: str = ""  # crawler.dossiers.voting_habits


class VersionGone(Exception):
    """An answer's dossier version can no longer be read, so the vote can't be counted, now or on any retry."""


def session_analysis(agenda, answers, attendance, vote_rules, action_rule=ORDINARY_ID, *, workspace_id=None):
    """The server vote analysis for a session run: present members from their answers, plus the members in
    `attendance` ({memberId: "absent" | "recused"}). Uses the agenda's ask and the `action_rule` id (already
    checked against the workspace's rules by the view). Each answer's member facts are read from the dossier
    version it was made from (in `workspace_id`'s dossiers, when given), with the council offices recorded with
    it. Raises VersionGone when one of those versions can't be read."""
    # In a fixed order, so ties in the rankings (outreach, flip path, pivotal) fall the same way however the answers
    # were gathered: a retry adds its answers after the kept ones.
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
    """(`agenda` plus "sponsorNames", the member ids of those sponsors). The sponsors are the active council
    members found to sponsor the item (simulation.sponsors), matched against the whole council so that overlapping
    names are told apart. The names are saved with the run and shown to Claude; whether a member is a sponsor is
    decided by member id, so it doesn't depend on the name their dossier version carries."""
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


def member_failure(pitch, code, error):
    """One SimulationRun.failures entry: who has no answer, why (a code and a message safe to show), and what a
    retry needs to ask them exactly as the run would have (the same dossier version, sponsor flag, offices and
    voting habit)."""
    return {
        "memberId": pitch.member_id,
        "memberName": pitch.version.name,
        "memberSlug": pitch.member_slug,
        "dossierVersionId": str(pitch.version.pk),
        "versionNo": pitch.version.version_no,
        "basis": pitch.basis,
        "sponsor": pitch.sponsor,
        "councilOffices": list(pitch.offices),
        "votingHabit": pitch.habit,
        "code": code,
        "error": error,
    }


def _answer(pitch, evidence, result):
    return {
        "memberId": pitch.member_id,
        "memberName": pitch.version.name,
        "memberSlug": pitch.member_slug,
        "dossierVersionId": str(pitch.version.pk),
        "versionNo": pitch.version.version_no,
        **result,
        **member_snapshot(pitch.version, pitch.basis, evidence),
        "councilOffices": list(pitch.offices),
        "votingHabit": pitch.habit,
    }


def ask_members(pitches, agenda, *, deadline, run_id):
    """Asks every pitch, at most SIMULATION_MAX_WORKERS at once, and returns (answers, failures), each in the
    pitches' order. One member's failure never stops the others: it becomes a failures entry, and the answers
    already made are kept. The one exception: once a call finds the AI credits exhausted, members not yet sent
    are not sent (each would fail the same way), and are recorded as failures with the same code."""
    agenda_embedding = DossierEmbedder().embed_question(_agenda_text(agenda))  # one agenda, one embedding
    # `failed` holds (pitch index, failure), so the failures can be returned in the pitches' order.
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
    """Sets the run's answers, failures, status and error from the members' outcomes (not saved):
    - every member answered: done, and a session run gets its vote analysis;
    - some answered: partial. The answers are kept; a session's vote isn't counted until the rest answer, since
      a count missing members would be wrong;
    - none answered: failed.
    When every member answered but a session's vote can't be counted (the analysis fails), the run is partial
    with no failures: the answers are paid for, so they are kept, and a retry only counts again (retry_work).
    When it can never be counted (an answer's dossier version is gone), the run is failed: retrying can't help.
    `run.failure_code` (not saved) is ai_credits_exhausted when the credits ran out, for the view's error."""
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
    # The credits message (it names the support email) comes first: nothing else can be fixed by retrying first.
    credit_reasons = [f["error"] for f in failures
                      if f["code"] == AI_CREDITS_EXHAUSTED and f["error"] != NOT_ASKED_AFTER_CREDITS]
    reason = credit_reasons[0] if credit_reasons else failures[0]["error"]
    if answers:
        run.status = SimulationRun.Status.PARTIAL
        # Only final failures left: a retry would answer 409 (retry_work), so don't offer one.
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
    `vote_rules` (the workspace's, from the auth service) is saved with the run as it was at the start.
    `attendance` ({memberId: "absent" | "recused"} for the members not pitched) marks a session run: the run then
    also gets the server vote analysis, under `action_rule`. Leave it None for a Prep run. A session run may have
    no dossiers (nobody present): it is counted without calling Claude.
    Every Claude call ends within SIMULATION_TIMEOUT_SECONDS of the start, so the run is always saved.
    Each member's failure is recorded on its own (see finish_run); a failure before any member is asked (the
    sponsor lookup, the agenda embedding) fails the run, with a reason safe to show (the details are logged)."""
    deadline = time.monotonic() + settings.SIMULATION_TIMEOUT_SECONDS
    kind = SimulationRun.Kind.SESSION if attendance is not None else SimulationRun.Kind.PREP
    # Saved first, so whatever goes wrong below (the sponsor lookup included) is saved as a failed run.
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
        # Not saved: tells the view which error to return (simulation.errors.run_failed).
        run.failure_code = failure_code(error)

    run.save()
    return run


# A run still marked running this long after it last started work was cut off (the worker died): it can be
# retried. Longer than any request can take (gunicorn's timeout is above SIMULATION_TIMEOUT_SECONDS).
STALE_RUNNING = timedelta(seconds=settings.SIMULATION_TIMEOUT_SECONDS + 60)


def is_final_failure(failure):
    """A failure no retry can fix: the member's dossier version is gone (saved before the code existed: by its
    message). The session has to be run again to be counted."""
    return failure["code"] == VERSION_UNAVAILABLE_CODE or failure["error"] == VERSION_UNAVAILABLE


def retry_work(run):
    """What a retry of the run would do: "ask" when some failed members can be asked again, "count" when every
    member of a session answered but its vote couldn't be counted (see finish_run), else None. A run cut off
    before it saved anything ("running", no answers, no failures) has nothing to count: its members were never
    recorded, and a count of the absent members alone would be wrong."""
    if any(not is_final_failure(failure) for failure in run.failures):
        return "ask"
    counting = run.status == SimulationRun.Status.PARTIAL or (
        run.status == SimulationRun.Status.RUNNING and bool(run.answers)
    )
    if not run.failures and counting and run.attendance is not None and run.analysis is None:
        return "count"
    return None


def _stale_running(now):
    """Running runs cut off (no request works this long), and those saved before updated_at existed."""
    return Q(status=SimulationRun.Status.RUNNING) & (
        Q(updated_at__isnull=True) | Q(updated_at__lt=now - STALE_RUNNING)
    )


def end_if_cut_off(run):
    """Marks failed a run left "running" by a worker that died, when a retry has nothing to do for it (a Prep run,
    or a session cut off before any answer was saved), so it isn't reported as running forever. Returns whether
    it was marked (and refreshes `run`)."""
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
    """Marks the run as running again if a retry has work to do (failed members, or a session's count; the view
    checks retry_work first) and nothing else is working on it, in one UPDATE, so two retries sent at once can't
    both ask the same members. Returns whether it was claimed."""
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
    """Asks again only the members in `run.failures` (claimed with claim_retry), each from the dossier version,
    sponsor flag and council offices recorded when the run was made, so the retried answers match the run's other
    answers. Answers already made are kept as they are. A final failure (is_final_failure) is kept without asking;
    with no failures, the session's vote is only counted again. Saves and returns the run (see finish_run).
    Whatever goes wrong (building the pitches, asking) leaves the run's answers, failures and analysis as they were
    before the retry, with its previous status, so it can be retried again: the claim's "running" must never be
    left behind."""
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
        # Put back whatever finish_run may have set before failing.
        logger.exception("Simulation run %s: retry failed", run.id)
        run.answers, run.failures, run.analysis = kept_answers, kept_failures, kept_analysis
        run.status = previous_status
        run.error = failure_reason(error)
        run.failure_code = failure_code(error)

    run.save()
    return run
