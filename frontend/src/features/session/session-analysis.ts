import { STANCES } from '@/data/stances';
import type { SessionRun } from '@/features/simulation/simulation-api';
import { ResponseContractError } from '@/lib/api/http';
import { stanceScore } from '@/lib/simulation/member-rows';
import type { Member } from '@/types/member';
import {
  ABSTAIN,
  WHIP_GROUPS,
  type ActionRule,
  type MemberRow,
  type PresentMemberRow,
  type SessionAnalysis,
  type TallySegment,
  type WhipGroup,
} from '@/types/simulation';

const NOT_VOTING_SEGMENT = { key: 'not-voting', label: 'Absent / recused', barClass: 'bg-navy/20' };

function contractError(problem: string): ResponseContractError {
  return new ResponseContractError(`The session analysis ${problem}`);
}

function memberRows(run: SessionRun, members: readonly Member[]): Map<string, MemberRow> {
  const memberByUuid = new Map(members.map((m) => [m.uuid, m]));
  const answerByUuid = new Map(run.answers.map((a) => [a.memberId, a]));
  const rows = new Map<string, MemberRow>();

  for (const id of run.analysis.order) {
    const member = memberByUuid.get(id);
    if (!member) throw contractError(`names a member this council doesn't have (${id})`);
    const answer = answerByUuid.get(id);
    const participation = run.attendance[id];
    if (answer && participation)
      throw contractError(`has ${member.name} both answering and not voting`);
    if (answer) {
      rows.set(id, {
        member,
        participation: 'present',
        stance: answer.stance,
        score: stanceScore(answer.stance),
        confidence: answer.confidence,
        answer,
      });
    } else if (participation) {
      rows.set(id, {
        member,
        participation,
        stance: null,
        score: 0,
        confidence: null,
        answer: null,
      });
    } else {
      throw contractError(`has no answer or attendance for ${member.name}`);
    }
  }
  if (rows.size !== run.answers.length + Object.keys(run.attendance).length) {
    throw contractError('does not cover every member in the run');
  }
  return rows;
}

function tallySegments(
  tally: SessionRun['analysis']['tally'],
  memberCount: number,
): TallySegment[] {
  const share = (n: number) => (memberCount ? (n / memberCount) * 100 : 0);
  const segments: TallySegment[] = STANCES.filter(
    (stance) => stance.label !== ABSTAIN || tally[ABSTAIN] > 0,
  ).map((stance) => ({
    key: stance.label,
    label: stance.label,
    count: tally[stance.label],
    widthPct: share(tally[stance.label]),
    barClass: stance.barClass,
  }));
  if (tally.notVoting > 0) {
    segments.push({
      ...NOT_VOTING_SEGMENT,
      count: tally.notVoting,
      widthPct: share(tally.notVoting),
    });
  }
  return segments;
}

export function movabilityOf(analysis: SessionAnalysis, row: PresentMemberRow): number {
  return analysis.movability[row.member.id] ?? 0; // every present member has one (checked on load)
}

export function toSessionAnalysis(
  run: SessionRun,
  members: readonly Member[],
  rules: readonly ActionRule[],
): SessionAnalysis {
  const server = run.analysis;
  const byId = memberRows(run, members);

  const row = (id: string): MemberRow => {
    const found = byId.get(id);
    if (!found) throw contractError(`refers to a member outside the session (${id})`);
    return found;
  };
  const presentRow = (id: string): PresentMemberRow => {
    const found = row(id);
    if (found.participation !== 'present') {
      throw contractError(
        `lists ${found.member.name} as voting, but they are ${found.participation}`,
      );
    }
    return found;
  };

  const rule = rules.find((r) => r.id === server.rule.id);
  if (!rule)
    throw contractError(`uses an action type this workspace doesn't have (${server.rule.id})`);

  const rows = server.order.map(row);
  const voting = rows.filter((r): r is PresentMemberRow => r.participation === 'present');
  if (voting.length !== server.present)
    throw contractError('present count does not match its members');
  const missingMovability = voting.find((r) => server.movability[r.member.uuid] === undefined);
  if (missingMovability)
    throw contractError(`has no movability for ${missingMovability.member.name}`);

  const groups = Object.fromEntries(
    WHIP_GROUPS.map((group) => [group, server.whip.groups[group].map(row)]),
  ) as Record<WhipGroup, MemberRow[]>;

  return {
    rule,
    rows,
    voting,
    notVoting: server.notVoting,
    threshold: server.threshold,
    direction: server.direction,
    target: server.target,
    goalCount: server.goalCount,
    outcome: server.outcome,
    tally: tallySegments(server.tally, rows.length),
    breakdown: server.breakdown,
    pivot: {
      goalCount: server.goalCount,
      target: server.target,
      mode: server.pivotal.mode,
      candidates: server.pivotal.candidates.map(({ memberId, priority }) => ({
        row: presentRow(memberId),
        priority,
      })),
    },
    lobby: server.outreach.map(presentRow),
    consentObjectors: server.consentObjectors.map(presentRow),
    evidenceGap: {
      members: server.evidenceGap.members.map(presentRow),
      decisive: server.evidenceGap.decisive,
    },
    abstentions: {
      members: server.abstentions.members.map(presentRow),
      rule: server.abstentions.rule,
    },
    quorum: server.quorum,
    whip: { ...server.whip, groups, flipPath: server.whip.flipPath.map(presentRow) },
    movability: Object.fromEntries(
      Object.entries(server.movability).map(([id, score]) => [presentRow(id).member.id, score]),
    ),
  };
}
