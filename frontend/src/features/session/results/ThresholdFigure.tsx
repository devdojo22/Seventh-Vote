import { projectedOutcome, type OutcomeTone } from '@/lib/simulation/session-summary';
import type { SessionAnalysis } from '@/types/simulation';

const TONE_CLASSES: Record<
  OutcomeTone,
  { panel: string; headline: string; track: string; progress: string }
> = {
  short: {
    panel: 'border-gold/35 bg-amber-bg',
    headline: 'text-amber',
    track: 'stroke-gold2',
    progress: 'stroke-gold',
  },
  met: {
    panel: 'border-pine/25 bg-pine-bg',
    headline: 'text-pine',
    track: 'stroke-pine/15',
    progress: 'stroke-pine',
  },
  neutral: {
    panel: 'border-line bg-paper',
    headline: 'text-navy',
    track: 'stroke-line',
    progress: 'stroke-navy',
  },
};

const RING_SIZE = 96;
const RING_STROKE = 10;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const CENTER = RING_SIZE / 2;
const TICK_REACH = RING_STROKE / 2 + 3;

function OutcomeRing({
  value,
  max,
  target,
  tone,
}: {
  value: number;
  max: number;
  target: number;
  tone: OutcomeTone;
}) {
  const classes = TONE_CLASSES[tone];
  const progress = max > 0 ? Math.min(1, value / max) : 0;
  const angle = max > 0 ? (Math.min(target, max) / max) * 2 * Math.PI : 0;
  const tick = (radius: number) => ({
    x: CENTER + radius * Math.cos(angle),
    y: CENTER + radius * Math.sin(angle),
  });
  const inner = tick(RING_RADIUS - TICK_REACH);
  const outer = tick(RING_RADIUS + TICK_REACH);

  return (
    <div className="relative size-24 shrink-0">
      <svg
        viewBox={`0 0 ${String(RING_SIZE)} ${String(RING_SIZE)}`}
        className="size-full -rotate-90 overflow-visible"
        aria-hidden="true"
      >
        <circle
          cx={CENTER}
          cy={CENTER}
          r={RING_RADIUS}
          fill="none"
          strokeWidth={RING_STROKE}
          className={classes.track}
        />
        {value > 0 && (
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RING_RADIUS}
            fill="none"
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE * (1 - progress)}
            className={classes.progress}
          />
        )}
        <line
          x1={inner.x}
          y1={inner.y}
          x2={outer.x}
          y2={outer.y}
          strokeWidth={2.5}
          strokeLinecap="round"
          className="stroke-navy"
        />
      </svg>
      <span className="absolute inset-0 grid place-content-center text-center leading-none">
        <span className="text-[26px] font-extrabold text-navy tabular-nums">{value}</span>
        <span className="mt-1 text-[11px] text-muted">of {max}</span>
      </span>
    </div>
  );
}

export function ThresholdFigure({ analysis }: { analysis: SessionAnalysis }) {
  const outcome = projectedOutcome(analysis);
  const classes = TONE_CLASSES[outcome.tone];
  const ring = outcome.ring;
  const label = ring
    ? `${outcome.headline}: ${String(ring.value)} of ${String(ring.max)}, ${String(ring.target)} needed`
    : outcome.headline;

  return (
    <div
      role="group"
      aria-label={label}
      className={`flex shrink-0 items-center gap-6 rounded-panel border px-7 py-6 sm:min-w-[340px] ${classes.panel}`}
    >
      {ring && <OutcomeRing {...ring} tone={outcome.tone} />}
      <div className="min-w-0">
        <p className="text-[11px] font-bold tracking-[0.14em] text-muted uppercase">
          Projected outcome
        </p>
        <p
          className={`mt-1 text-2xl leading-tight font-extrabold tracking-[-0.02em] ${classes.headline}`}
        >
          {outcome.headline}
        </p>
        <p className="mt-1.5 text-[13px] leading-snug text-ink/75">{outcome.count}</p>
        <p className="text-[13px] leading-snug text-ink/75">{outcome.gap}</p>
      </div>
    </div>
  );
}
