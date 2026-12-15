import { useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/Select';
import { plural } from '@/lib/plural';
import { useSessionStore } from '@/stores/session-store';
import type { SessionAnalysis, SessionComparison } from '@/types/simulation';
import {
  ACTUAL_VOTE_LABELS,
  OUTCOME_LABELS,
  PREDICTED_VOTE_LABELS,
  RESULT_BADGE_CLASSES,
  RESULT_LABELS,
  VOTE_OPTIONS,
  accuracyText,
  comparisonHeadline,
  completeVotes,
  initialVotes,
  missingVotes,
  type VoteChoice,
} from '../session-comparison';

const EYEBROW = 'block text-[11px] font-bold tracking-[0.16em] text-gold uppercase';
const SESSION_ONLY =
  'Session-only: the comparison isn’t saved, and it clears when you run a new session.';

function ComparisonResults({
  comparison,
  onEdit,
}: {
  comparison: SessionComparison;
  onEdit: () => void;
}) {
  const { summary, predicted, actual } = comparison;
  const tiles = [
    { label: 'Matched', value: summary.matched },
    { label: 'Missed', value: summary.missed },
    { label: 'No call', value: summary.noCall },
    { label: 'Attendance changed', value: summary.attendanceChanged },
  ];
  return (
    <div className="space-y-5">
      <div>
        <h3
          className={`font-display text-xl font-bold sm:text-[22px] ${comparison.outcomeMatched ? 'text-pine' : 'text-brick'}`}
        >
          {comparisonHeadline(comparison)}
        </h3>
        <p className="mt-2 text-[13px] text-muted sm:text-sm">
          Accuracy: {accuracyText(comparison)}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-xl border border-line px-4 py-3">
            <dt className="text-[11px] font-bold tracking-wide text-muted uppercase">
              {tile.label}
            </dt>
            <dd className="mt-1 font-display text-2xl leading-none font-bold text-navy">
              {tile.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-xl bg-paper px-4 py-3 text-[13px]">
          <strong className="block text-[11px] font-bold tracking-wide text-navy uppercase">
            Projected
          </strong>
          <span className="text-muted">
            {predicted.yes} yes · {predicted.no} no ·{' '}
            {predicted.abstain > 0 && <>{predicted.abstain} abstain · </>}
            {predicted.undecided} undecided — the item {OUTCOME_LABELS[predicted.outcome]}
          </span>
        </div>
        <div className="rounded-xl bg-paper px-4 py-3 text-[13px]">
          <strong className="block text-[11px] font-bold tracking-wide text-navy uppercase">
            Actual · {actual.threshold.label}
          </strong>
          <span className="text-muted">
            {actual.yes} yes · {actual.no} no · {actual.abstain} abstain · {actual.absent} absent ·{' '}
            {actual.recused} recused — the item {OUTCOME_LABELS[actual.outcome]}
          </span>
        </div>
      </div>

      <ol className="divide-y divide-line2 overflow-hidden rounded-xl border border-line">
        {comparison.members.map(({ row, predicted: call, actual: vote, result }) => (
          <li
            key={row.member.id}
            className="grid grid-cols-1 items-center gap-2 p-3.5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:gap-4"
          >
            <div className="min-w-0">
              <strong className="block truncate text-sm font-semibold text-navy">
                {row.member.name}
              </strong>
              <span className="block truncate text-xs text-muted">{row.member.district}</span>
            </div>
            <span className="text-xs text-muted">
              Projected: <strong className="text-navy">{PREDICTED_VOTE_LABELS[call]}</strong>
            </span>
            <span className="text-xs text-muted">
              Actual: <strong className="text-navy">{ACTUAL_VOTE_LABELS[vote]}</strong>
            </span>
            <Badge className={RESULT_BADGE_CLASSES[result]}>{RESULT_LABELS[result]}</Badge>
          </li>
        ))}
      </ol>

      <div className="flex flex-col gap-3 border-t border-line2 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs leading-relaxed text-muted">
          A call is a match when the member’s yes or not-yes (no or abstain) matches the projection;
          a projected abstention is scored the same way, as not yes. Undecided members are not
          called. {SESSION_ONLY}
        </p>
        <Button variant="secondary" onClick={onEdit}>
          Edit votes
        </Button>
      </div>
    </div>
  );
}

export function ComparisonPanel({ analysis }: { analysis: SessionAnalysis }) {
  const comparison = useSessionStore((s) => s.comparison);
  const status = useSessionStore((s) => s.comparisonStatus);
  const compare = useSessionStore((s) => s.compare);
  const clearComparison = useSessionStore((s) => s.clearComparison);
  const [votes, setVotes] = useState(() => initialVotes(analysis));
  const loading = status.state === 'loading';
  const missing = missingVotes(votes);
  const complete = completeVotes(votes);

  const setVote = (uuid: string, vote: VoteChoice) => setVotes((v) => ({ ...v, [uuid]: vote }));

  return (
    <Card padded={false} className="space-y-6 p-5 sm:p-8">
      <div className="min-w-0">
        <span className={EYEBROW}>Comparison overlay</span>
        <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-muted sm:text-sm">
          Enter how each member actually voted to compare the session with the real result. The
          actual outcome is counted under the same rule, with the actual attendance.
        </p>
      </div>

      {comparison ? (
        <ComparisonResults comparison={comparison} onEdit={clearComparison} />
      ) : (
        <form
          noValidate
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (complete) void compare(complete);
          }}
        >
          <ol className="divide-y divide-line2 rounded-xl border border-line">
            {analysis.rows.map((row) => (
              <li
                key={row.member.id}
                className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <strong className="block truncate text-sm font-semibold text-navy">
                    {row.member.name}
                  </strong>
                  <span className="block truncate text-xs text-muted">
                    {row.member.district} · projected{' '}
                    {row.participation === 'present' ? row.stance : row.participation}
                  </span>
                </div>
                <Select
                  size="sm"
                  aria-label={`Actual vote for ${row.member.name}`}
                  options={VOTE_OPTIONS}
                  value={votes[row.member.uuid] ?? ''}
                  onChange={(vote) => setVote(row.member.uuid, vote)}
                  aria-invalid={votes[row.member.uuid] === ''}
                />
              </li>
            ))}
          </ol>

          {status.state === 'error' && (
            <Callout title="Couldn’t compare the vote">
              <span role="alert">{status.message}</span>
            </Callout>
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-muted">
              {missing > 0
                ? `${String(missing)} member${plural(missing)} still to enter. `
                : 'Every vote entered. '}
              {SESSION_ONLY}
            </p>
            <Button type="submit" disabled={!complete || loading} aria-busy={loading}>
              {loading ? 'Comparing…' : 'Compare with the actual vote'}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
