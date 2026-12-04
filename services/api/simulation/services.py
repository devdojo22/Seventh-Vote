import logging
import time
from concurrent.futures import ThreadPoolExecutor
from django.conf import settings
from ai.embeddings import DossierEmbedder
from ai.llm import ask_member, failure_reason
from ai.retrieval import find_evidence
from council.simulation_version import simulation_version
from simulation.models import SimulationRun
from council.models import Dossier
from simulation.snapshot import member_snapshot
from simulation.sponsors import find_sponsors
from simulation.voting import (
    ASK_DIRECTIONS, ORDINARY_ID, Row, action_rules, analyze_session, member_facts, procedure_of, quorum_of, rule_or_ordinary,
    seat_count_for,
)

logger = logging.getLogger(__name__)


def session_analysis(agenda, members, answers, attendance, vote_rules, action_rule=ORDINARY_ID):
    """The server vote analysis for a session run: present members from their answers, plus the members in
    `attendance` ({memberId: "absent" | "recused"}). Uses the agenda's ask and the `action_rule` id (already
    checked against the workspace's rules by the view)."""
    rows = [
        Row(str(dossier.member_id), "present", answer["stance"], answer["confidence"], member_facts(version))
        for (dossier, version, _), answer in zip(members, answers)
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


def run_simulation(*, workspace_id, user_id, agenda, dossiers, vote_rules=None, attendance=None,
                   action_rule=ORDINARY_ID):
    """Pitches `agenda` to every dossier in `dossiers` and saves the run with all the answers.
    `vote_rules` (the workspace's, from the auth service) is saved with the run as it was at the start.
    `attendance` ({memberId: "absent" | "recused"} for the members not pitched) marks a session run: the run then
    also gets the server vote analysis, under `action_rule`. Leave it None for a Prep run. A session run may have
    no dossiers (nobody present): it is counted without calling Claude.
    Every Claude call ends within SIMULATION_TIMEOUT_SECONDS of the start, so the run is always saved.
    If anything fails, the run is saved as failed, with a reason safe to show (the details are logged)."""
    deadline = time.monotonic() + settings.SIMULATION_TIMEOUT_SECONDS
    kind = SimulationRun.Kind.SESSION if attendance is not None else SimulationRun.Kind.PREP
    # Saved first, so whatever goes wrong below (the sponsor lookup included) is saved as a failed run.
    run = SimulationRun.objects.create(
        workspace_id=workspace_id, run_by=user_id, agenda=agenda, vote_rules=vote_rules, attendance=attendance,
        kind=kind,
    )
    agenda_text = f"{agenda['title']}. {agenda['description']}"

    try:
        agenda, sponsor_ids = with_sponsor_names(agenda, workspace_id)
        run.agenda = agenda
        members, bases, results = [], [], []
        if dossiers:
            # One agenda, so one embedding for every member's evidence search.
            agenda_embedding = DossierEmbedder().embed_question(agenda_text)
            for dossier in dossiers:
                chosen = simulation_version(dossier)
                evidence = find_evidence(
                    chosen.version, agenda_text, agenda_embedding=agenda_embedding,
                    topic=agenda.get("categoryId"), diverse=settings.SIMULATION_EVIDENCE_MMR,
                )
                members.append((dossier, chosen.version, evidence))
                bases.append(chosen.basis)

            with ThreadPoolExecutor(max_workers=settings.SIMULATION_MAX_WORKERS) as pool:
                results = list(pool.map(
                    lambda m: ask_member(
                        m[1], agenda, m[2], deadline=deadline, sponsor=str(m[0].member_id) in sponsor_ids
                    ),
                    members,
                ))

        run.answers = [
            {
                "memberId": str(dossier.member_id),
                "memberName": version.name,
                "memberSlug": dossier.member.slug,
                "dossierVersionId": str(version.pk),
                "versionNo": version.version_no,
                **result,
                **member_snapshot(version, basis, evidence),
            }
            for (dossier, version, evidence), basis, result in zip(members, bases, results)
        ]
        if attendance is not None:
            run.analysis = session_analysis(agenda, members, results, attendance, vote_rules, action_rule)
        run.status = SimulationRun.Status.DONE
    except Exception as error:
        logger.exception("Simulation run %s failed", run.id)
        run.status = SimulationRun.Status.FAILED
        run.error = failure_reason(error)

    run.save()
    return run
