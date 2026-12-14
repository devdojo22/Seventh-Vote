import type { ServerComparison } from '@/features/simulation/simulation-api';
import { ResponseContractError } from '@/lib/api/http';
import type {
  ActualVote,
  ComparisonResult,
  ItemOutcome,
  PredictedVote,
  SessionAnalysis,
  SessionComparison,
} from '@/types/simulation';

export type VoteChoice = ActualVote | '';

export const ACTUAL_VOTE_LABELS: Record<ActualVote, string> = {
  yes: 'Yes',
  no: 'No',
  abstain: 'Abstain',
  absent: 'Absent',
  recused: 'Recused',
};

export const PREDICTED_VOTE_LABELS: Record<PredictedVote, string> = {
  yes: 'Yes',
  no: 'No',
  abstain: 'Abstain',
  undecided: 'Undecided',
  absent: 'Absent',
  recused: 'Recused',
};

export const RESULT_LABELS: Record<ComparisonResult, string> = {
  match: 'Match',
  miss: 'Miss',
  no_call: 'No call',
  attendance_changed: 'Attendance changed',
  not_voting: 'Not voting',
};

export const OUTCOME_LABELS: Record<ItemOutcome, string> = {
  passes: 'passes',
  fails: 'fails',
  no_quorum: 'has no quorum',
  unreachable: 'can’t reach its threshold',
  stays: 'stays on consent',
  pulled: 'is pulled from consent',
};

export const VOTE_OPTIONS: readonly { value: VoteChoice; label: string }[] = [
  { value: '', label: 'Choose…' },
  ...(Object.entries(ACTUAL_VOTE_LABELS) as [ActualVote, string][]).map(([value, label]) => ({
    value,
    label,
  })),
];

/** Badge colors per result: green for a match, red for a miss, neutral otherwise. */
export const RESULT_BADGE_CLASSES: Record<ComparisonResult, string> = {
  match: 'bg-pine-bg text-pine',
  miss: 'bg-brick-bg text-brick',
  no_call: 'border border-line bg-paper text-muted',
  attendance_changed: 'border border-gold/40 bg-amber-bg text-amber',
  not_voting: 'border border-line bg-paper text-muted',
};

export function initialVotes(analysis: SessionAnalysis): Record<string, VoteChoice> {
  return Object.fromEntries(
    analysis.rows.map((r) => [r.member.uuid, r.participation === 'present' ? '' : r.participation]),
  );
}

export function missingVotes(votes: Readonly<Record<string, VoteChoice>>): number {
  return Object.values(votes).filter((v) => v === '').length;
}

export function completeVotes(
  votes: Readonly<Record<string, VoteChoice>>,
): Record<string, ActualVote> | null {
  const entries = Object.entries(votes);
  if (entries.some(([, v]) => v === '')) return null;
  return Object.fromEntries(entries) as Record<string, ActualVote>;
}

export function toSessionComparison(
  server: ServerComparison,
  analysis: SessionAnalysis,
): SessionComparison {
  const byUuid = new Map(analysis.rows.map((r) => [r.member.uuid, r]));
  if (server.rule.id !== analysis.rule.id) {
    throw new ResponseContractError('The comparison used a different action type than the session');
  }
  if (server.members.length !== analysis.rows.length) {
    throw new ResponseContractError('The comparison does not cover every member of the session');
  }
  const members = server.members.map(({ memberId, ...rest }) => {
    const row = byUuid.get(memberId);
    if (!row)
      throw new ResponseContractError(`The comparison names an unknown member (${memberId})`);
    return { row, ...rest };
  });
  return {
    members,
    summary: server.summary,
    predicted: server.predicted,
    actual: server.actual,
    outcomeMatched: server.outcomeMatched,
  };
}

export function accuracyText({ summary }: SessionComparison): string {
  if (summary.accuracy === null) return 'No member was called, so there is no accuracy to report.';
  const pct = Math.round(summary.accuracy * 100);
  return `${String(pct)}% of called members (${String(summary.matched)} of ${String(summary.called)})`;
}

export function comparisonHeadline({
  outcomeMatched,
  predicted,
  actual,
}: SessionComparison): string {
  return outcomeMatched
    ? `The projection was right: the item ${OUTCOME_LABELS[actual.outcome]}`
    : `The projection was wrong: predicted it ${OUTCOME_LABELS[predicted.outcome]}, but it ${OUTCOME_LABELS[actual.outcome]}`;
}

export function comparisonByMember(
  comparison: SessionComparison | null,
): ReadonlyMap<string, SessionComparison['members'][number]> {
  return new Map((comparison?.members ?? []).map((m) => [m.row.member.id, m]));
}
