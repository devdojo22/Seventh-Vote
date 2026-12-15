import { CATEGORY_LABELS } from '@/data/agenda';
import { sessionAgenda } from '@/features/session/session-agenda';
import { movabilityOf } from '@/features/session/session-analysis';
import { whipCopy, whipGroups } from '@/features/session/whip-summary';
import {
  AGENDA_LIMITS,
  type SimulationAgenda,
  type SimulationAnswer,
} from '@/features/simulation/simulation-api';
import type { Member, MemberId } from '@/types/member';
import {
  ABSTAIN,
  type ActionRule,
  type Ask,
  type AttendanceStatus,
  type CategoryId,
  type PivotalMode,
  type SessionAnalysis,
  type SessionInput,
  type StanceLabel,
} from '@/types/simulation';

export const MAX_DATA_GAPS = 3;

export interface PrepValues {
  memberId: MemberId;
  category: CategoryId;
  ask: Ask;
  pitch: string;
}

export interface PrepSession {
  input: SessionInput;
  rule: ActionRule;
  analysis: SessionAnalysis | null;
}

export interface MemberPlace {
  sessionTitle: string;
  participation: AttendanceStatus;
  sessionStance: StanceLabel | null;
  whipGroup: string;
  whipTitle: string;
  likely: number;
  target: number;
  movability: number | null;
  pivotal: { priority: number; mode: Exclude<PivotalMode, 'none'> } | null;
  flipPath: { rank: number; of: number } | null;
  outreachRank: number | null;
}

export interface PrepBrief {
  answer: SimulationAnswer;
  place: MemberPlace | null;
  values: PrepValues;
}

function pitchTitle(pitch: string): string {
  const max = AGENDA_LIMITS.title;
  if (pitch.length <= max) return pitch;
  const cut = pitch.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function isSessionItem(values: PrepValues, session: PrepSession | null): boolean {
  return Boolean(session && values.pitch.trim() === session.input.desc.trim());
}

export function isSessionVote(values: PrepValues, session: PrepSession | null): boolean {
  return isSessionItem(values, session) && values.ask === session?.input.ask;
}

export function prepAgenda(values: PrepValues, session: PrepSession | null): SimulationAgenda {
  const pitch = values.pitch.trim();
  const base = {
    description: pitch,
    category: CATEGORY_LABELS[values.category],
    categoryId: values.category,
    ask: values.ask,
  };
  if (session && isSessionItem(values, session)) {
    const { context } = sessionAgenda(session.input, session.rule);
    return { ...base, title: session.input.title, ...(context && { context }) };
  }
  return { ...base, title: pitchTitle(pitch) };
}

export function memberPlace(
  analysis: SessionAnalysis,
  memberId: MemberId,
  sessionTitle: string,
): MemberPlace | null {
  const row = analysis.rows.find((r) => r.member.id === memberId);
  if (!row) return null;
  const isMember = (r: { member: Member }) => r.member.id === memberId;
  const group = whipGroups(analysis).find((g) => g.rows.some(isMember));
  const candidate = analysis.pivot.candidates.find((c) => isMember(c.row));
  const { mode } = analysis.pivot;
  const flipRank = analysis.whip.flipPath.findIndex(isMember);
  const outreachRank = analysis.lobby.findIndex(isMember);

  return {
    sessionTitle,
    participation: row.participation,
    sessionStance: row.stance,
    whipGroup: group?.label ?? '',
    whipTitle: whipCopy(analysis).title,
    likely: analysis.whip.likely,
    target: analysis.whip.target,
    movability: row.participation === 'present' ? movabilityOf(analysis, row) : null,
    pivotal: candidate && mode !== 'none' ? { priority: candidate.priority, mode } : null,
    flipPath: flipRank >= 0 ? { rank: flipRank + 1, of: analysis.whip.needed } : null,
    outreachRank: outreachRank >= 0 ? outreachRank + 1 : null,
  };
}

export function placeFacts(place: MemberPlace): { label: string; value: string }[] {
  const facts = [
    {
      label: 'Whip group',
      value:
        place.participation === 'present' ? place.whipGroup : `Not voting (${place.participation})`,
    },
    { label: 'Session read', value: place.sessionStance ?? 'Not simulated' },
  ];
  if (place.participation !== 'present') return facts;
  const { pivotal, flipPath, outreachRank, movability } = place;
  return [
    ...facts,
    {
      label: 'Movability',
      value: movability === null ? 'Not rated' : `${String(movability)} / 100`,
    },
    {
      label: 'Pivotal',
      value: pivotal
        ? `${pivotal.mode === 'reach' ? 'Can become the deciding vote' : 'Must be held'} · priority ${String(pivotal.priority)}`
        : 'No single-member swing',
    },
    {
      label: 'Flip path',
      value: flipPath
        ? `#${String(flipPath.rank)} of ${String(flipPath.of)} needed`
        : 'Not on the flip path',
    },
    {
      label: 'Outreach',
      value: outreachRank ? `Conversation ${String(outreachRank)}` : 'Not in the first three',
    },
  ];
}

export function placeNote(place: MemberPlace, freshStance: StanceLabel): string | null {
  if (place.participation !== 'present') {
    return `In the session this member was ${place.participation}, so they aren’t counted in its vote.`;
  }
  if (place.sessionStance && place.sessionStance !== freshStance) {
    return `In the session this member read as ${place.sessionStance}; this fresh read is ${freshStance}. The session’s count still uses ${place.sessionStance} until the session is run again.`;
  }
  return null;
}

export function abstainNote(stance: StanceLabel): string | null {
  if (stance !== ABSTAIN) return null;
  return 'Predicted to abstain: present, but voting neither yes nor no. An abstention counts as present and not a yes vote: it doesn’t help pass an item, and it counts toward a block as a no would.';
}

export function prepPlace(values: PrepValues, session: PrepSession | null): MemberPlace | null {
  if (!session?.analysis || !isSessionVote(values, session)) return null;
  return memberPlace(session.analysis, values.memberId, session.input.title);
}
