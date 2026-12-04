import { Link } from 'react-router';
import { ArrowRightIcon, CheckCircleIcon } from '@/components/ui/icons';
import { approvalDescription, draftsLabel, type ApprovalSummary } from './chamber-summary';

const DOSSIERS_PATH = '/dossiers';

const RING_SIZE = 80;
const RING_STROKE = 8;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

interface DossierApprovalCardProps {
  summary: ApprovalSummary;
  canReview: boolean;
}

export function DossierApprovalCard({ summary, canReview }: DossierApprovalCardProps) {
  const { total, approved, drafts } = summary;
  const progress = total > 0 ? approved / total : 0;
  const approvedLabel = `${String(approved)} of ${String(total)} dossiers approved`;

  return (
    <section
      aria-labelledby="dossiers-approved-title"
      className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-6 rounded-panel border border-line bg-white py-5.5 pr-6.5 pl-5.5 shadow-panel min-[820px]:grid-cols-[auto_minmax(0,1fr)_auto]"
    >
      <div className="relative size-20 shrink-0">
        <svg
          viewBox={`0 0 ${String(RING_SIZE)} ${String(RING_SIZE)}`}
          className="size-full -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            strokeWidth={RING_STROKE}
            className="stroke-draft-tint"
          />
          {approved > 0 && (
            <circle
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RING_RADIUS}
              fill="none"
              strokeWidth={RING_STROKE}
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE * (1 - progress)}
              className="stroke-teal"
            />
          )}
        </svg>
        <span className="absolute inset-0 grid place-content-center text-center leading-none">
          <span className="text-xl font-extrabold text-navy tabular-nums">{approved}</span>
          <span className="mt-1 text-[11px] text-muted">of {total}</span>
        </span>
      </div>

      <div className="min-w-0">
        <h2 id="dossiers-approved-title" className="text-[17px] font-bold text-navy">
          Dossiers approved
        </h2>
        <p className="mt-1 text-[13px] text-muted">{approvalDescription(summary)}</p>
        <div
          role="img"
          aria-label={approvedLabel}
          className="mt-3.5 grid gap-1"
          style={{ gridTemplateColumns: `repeat(${String(total)}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: total }, (_, i) => (
            <span
              key={i}
              className={`h-2 rounded-[3px] ${i < approved ? 'bg-teal' : 'bg-draft'}`}
            />
          ))}
        </div>
        <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs font-semibold text-muted">
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-xs bg-teal" />
            {approved} approved
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-xs bg-draft" />
            {drafts} in draft
          </li>
        </ul>
      </div>

      {drafts === 0 ? (
        <p className="col-span-2 flex items-center justify-center gap-1.5 text-[13.5px] font-bold text-teal min-[820px]:col-span-1">
          <CheckCircleIcon className="size-4" />
          All dossiers approved
        </p>
      ) : (
        canReview && (
          <Link
            to={DOSSIERS_PATH}
            className="group col-span-2 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-navy px-5 text-[13.5px] font-bold whitespace-nowrap text-white transition hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-navy active:translate-y-px motion-reduce:transition-none min-[820px]:col-span-1"
          >
            Review {draftsLabel(drafts)}
            <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        )
      )}
    </section>
  );
}
