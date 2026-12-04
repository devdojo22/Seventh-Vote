import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Meter } from '@/components/ui/Meter';
import { STANCES } from '@/data/stances';
import { NOTHING_IN_EVIDENCE } from '@/features/simulation/simulation-text';
import type { SessionAnalysis } from '@/types/simulation';
import { movabilityOf } from '../session-analysis';
import {
  NO_FLIP_PATH,
  showsFlipPath,
  whipCopy,
  whipFootnote,
  whipGroups,
  whipStats,
} from '../whip-summary';

const STATUS_TONE: Record<SessionAnalysis['whip']['status'], string> = {
  secured: 'text-pine',
  likely: 'text-pine',
  short: 'text-brick',
  unreachable: 'text-brick',
  consent: 'text-navy',
};

const NOT_VOTING_DOT = 'bg-navy/20';

function dotClass(stance: string | null): string {
  return STANCES.find((s) => s.label === stance)?.barClass ?? NOT_VOTING_DOT;
}

export function WhipPanel({ analysis }: { analysis: SessionAnalysis }) {
  const { whip } = analysis;
  const { title, desc } = whipCopy(analysis);

  return (
    <Card padded={false} className="space-y-6 p-5 sm:p-8">
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <span className="block text-[11px] font-bold tracking-[0.16em] text-gold uppercase">
            Whip count
          </span>
          <h3
            className={`mt-1.5 font-display text-xl font-bold sm:text-[22px] ${STATUS_TONE[whip.status]}`}
          >
            {title}
          </h3>
          <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-muted sm:text-sm">{desc}</p>
        </div>
        <div className="w-full shrink-0 rounded-2xl bg-paper px-6 py-4 text-center sm:w-auto sm:min-w-[200px]">
          <strong className="block font-display text-3xl leading-none font-bold text-navy">
            {whip.likely} / {whip.target}
          </strong>
          <span className="mt-2 block text-xs leading-tight font-semibold text-navy/80">
            counted · target
          </span>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {whipStats(analysis).map((stat) => (
          <div key={stat.key} className="rounded-xl border border-line px-4 py-3">
            <dt className="text-[11px] font-bold tracking-wide text-muted uppercase">
              {stat.label}
            </dt>
            <dd className="mt-1 font-display text-2xl leading-none font-bold text-navy">
              {stat.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {whipGroups(analysis).map((group) => (
          <section
            key={group.key}
            aria-label={`${group.label}: ${String(group.rows.length)}`}
            className="rounded-xl border border-line bg-paper/40 p-4"
          >
            <header className="mb-2.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-xs font-bold text-navy">
                <span aria-hidden className={`size-2.5 rounded-full ${dotClass(group.stance)}`} />
                {group.label}
              </span>
              <strong className="font-display text-lg leading-none text-navy">
                {group.rows.length}
              </strong>
            </header>
            {group.rows.length > 0 ? (
              <ul className="space-y-1 text-[13px] text-navy/90">
                {group.rows.map((row) => (
                  <li key={row.member.id} className="truncate">
                    {row.member.name}
                    {row.participation !== 'present' && (
                      <span className="text-muted"> · {row.participation}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted">Nobody</p>
            )}
            {group.countsTowardGoal && (
              <p className="mt-2 text-[11px] font-semibold text-gold">Counts toward the block</p>
            )}
          </section>
        ))}
      </div>

      {showsFlipPath(analysis) ? (
        <div className="space-y-3">
          <h4 className="text-[11px] font-bold tracking-[0.12em] text-navy/80 uppercase">
            Flip path · {whip.flipPath.length} of {whip.needed} needed
          </h4>
          {whip.flipPath.length > 0 ? (
            <ol className="divide-y divide-line2 overflow-hidden rounded-xl border border-line">
              {whip.flipPath.map((row, i) => {
                const priority = movabilityOf(analysis, row);
                return (
                  <li
                    key={row.member.id}
                    className="grid grid-cols-1 items-center gap-3 p-4 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)] md:gap-5"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="w-4 shrink-0 text-right font-display text-sm font-bold text-muted/70">
                        {i + 1}
                      </span>
                      <Avatar name={row.member.name} size="sm" />
                      <div className="min-w-0">
                        <strong className="block truncate text-sm font-semibold text-navy">
                          {row.member.name}
                        </strong>
                        <span className="block truncate text-xs text-muted">
                          {row.member.district} · {row.stance}
                        </span>
                      </div>
                    </div>
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs text-muted">
                        <span className="font-medium">Movability</span>
                        <strong className="font-bold text-navy">{priority}</strong>
                      </div>
                      <Meter
                        percent={priority}
                        label={`Movability ${String(priority)} out of 100`}
                      />
                    </div>
                    <div className="rounded-xl bg-paper px-3.5 py-2.5 text-xs">
                      <strong className="block text-[11px] font-bold tracking-wide text-navy uppercase">
                        Best lever
                      </strong>
                      <span className="mt-0.5 block leading-snug text-muted">
                        {row.answer.levers[0] ?? NOTHING_IN_EVIDENCE}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <EmptyState title={NO_FLIP_PATH.title}>{NO_FLIP_PATH.body}</EmptyState>
          )}
        </div>
      ) : null}

      <p className="border-t border-line2 pt-5 text-xs leading-relaxed text-muted">
        {whipFootnote(analysis)}
      </p>
    </Card>
  );
}
