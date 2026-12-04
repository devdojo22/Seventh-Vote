import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Meter } from '@/components/ui/Meter';
import { NOTHING_IN_EVIDENCE } from '@/features/simulation/simulation-text';
import { pivotalCopy, pivotalFootnote } from '@/lib/simulation/session-summary';
import type { SessionAnalysis } from '@/types/simulation';

const ROW_GRID = 'md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)] md:gap-5';

export function PivotalPanel({ analysis }: { analysis: SessionAnalysis }) {
  const { pivot } = analysis;
  const { title, desc, action } = pivotalCopy(analysis);
  const count = pivot.candidates.length;

  return (
    <Card padded={false} className="space-y-6 p-5 sm:p-8">
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <span className="block text-[11px] font-bold tracking-[0.16em] text-gold uppercase">
            Pivotal-voter view
          </span>
          <h3 className="mt-1.5 font-display text-xl font-bold text-navy sm:text-[22px]">
            {title}
          </h3>
          <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-muted sm:text-sm">{desc}</p>
        </div>
        <div className="w-full shrink-0 rounded-2xl bg-paper px-6 py-4 text-center sm:w-auto sm:min-w-[240px]">
          <strong className="block font-display text-3xl leading-none font-bold text-navy">
            {count}
          </strong>
          <span className="mt-2 block text-xs leading-tight font-semibold text-navy/80">
            pivotal {count === 1 ? 'member' : 'members'}
          </span>
          <span className="mt-0.5 block text-[11px] leading-tight text-muted">
            one flip changes the result
          </span>
        </div>
      </div>

      {count > 0 ? (
        <div className="overflow-hidden rounded-xl border border-line">
          <div
            className={`hidden border-b border-line bg-paper px-4 py-2.5 text-[11px] font-bold tracking-wide text-navy uppercase md:grid ${ROW_GRID}`}
          >
            <span className="pl-7">Member</span>
            <span>
              Priority{' '}
              <span className="font-medium tracking-normal text-muted normal-case">
                (movability × pivotality)
              </span>
            </span>
            <span>{action}</span>
          </div>
          <ol className="divide-y divide-line2">
            {pivot.candidates.map(({ row, priority }, i) => {
              const movable = row.stance !== null && !row.stance.startsWith('Strong');
              return (
                <li
                  key={row.member.id}
                  className={`grid grid-cols-1 items-center gap-3 p-4 transition-colors hover:bg-paper/60 ${ROW_GRID}`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="w-4 shrink-0 text-right font-display text-sm font-bold text-muted/70">
                      {i + 1}
                    </span>
                    <Avatar name={row.member.name} size="sm" />
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <strong className="block truncate text-sm font-semibold text-navy">
                          {row.member.name}
                        </strong>
                        {movable && (
                          <Badge className="border border-amber/30 bg-amber-bg px-2 py-0.5 text-[10px] text-amber">
                            Most movable
                          </Badge>
                        )}
                      </div>
                      <span className="block truncate text-xs text-muted">
                        {row.member.district} · {row.stance}
                      </span>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs text-muted">
                      <span className="font-medium md:invisible">Priority</span>
                      <span>
                        <strong className="font-bold text-navy">{priority}</strong>
                        <span className="text-muted/70"> / 100</span>
                      </span>
                    </div>
                    <Meter percent={priority} label={`Priority score ${priority} out of 100`} />
                  </div>

                  <div className="rounded-xl bg-paper px-3.5 py-2.5 text-xs">
                    <strong className="mb-0.5 block text-[11px] font-bold tracking-wide text-navy uppercase md:hidden">
                      {action}
                    </strong>
                    <span className="block leading-snug text-muted">
                      {row.answer.levers[0] ?? NOTHING_IN_EVIDENCE}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ) : (
        <EmptyState title="There is no marginal one-member meeting in this projection.">
          Use the member reads below to build or defend a broader coalition.
        </EmptyState>
      )}

      <p className="border-t border-line2 pt-5 text-xs leading-relaxed text-muted">
        {pivotalFootnote(analysis)}
      </p>
    </Card>
  );
}
