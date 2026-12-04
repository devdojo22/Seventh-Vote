import { CalendarIcon } from '@/components/ui/icons';
import type { CouncilOfficer } from '@/types/council';

interface ChamberHeaderProps {
  councilName: string;
  termLabel: string;
  termMeta: string;
  officers: CouncilOfficer[];
}

export function ChamberHeader({ councilName, termLabel, termMeta, officers }: ChamberHeaderProps) {
  return (
    <header className="space-y-5">
      <div>
        <p className="mb-2 text-[11px] font-bold tracking-[0.14em] text-gold uppercase">
          Council chamber
        </p>
        <div className="flex flex-col gap-5 min-[820px]:flex-row min-[820px]:items-end min-[820px]:justify-between">
          <div className="min-w-0">
            <h1 className="text-[28px] leading-[1.08] font-extrabold tracking-[-0.035em] text-navy min-[820px]:text-[38px]">
              {councilName}, at a glance
            </h1>
            <p className="mt-3 max-w-[500px] text-[14.5px] leading-[1.65] text-muted">
              Explore the public record behind each member’s digital twin, then test an agenda item
              against the full chamber.
            </p>
          </div>
          {termLabel && <CouncilTermCard termLabel={termLabel} meta={termMeta} />}
        </div>
      </div>

      {officers.length > 0 && <LeadershipBanner officers={officers} />}
    </header>
  );
}

function CouncilTermCard({ termLabel, meta }: { termLabel: string; meta: string }) {
  return (
    <div className="flex w-full shrink-0 items-center gap-4 rounded-panel border border-line bg-white p-4 shadow-panel min-[820px]:w-auto">
      <span
        aria-hidden="true"
        className="grid size-12 shrink-0 place-items-center rounded-tile bg-gold-tint text-gold"
      >
        <CalendarIcon className="size-6" />
      </span>
      <div className="min-w-0">
        <p className="text-[12.5px] font-semibold text-muted">Council term</p>
        <p className="text-[28px] leading-tight font-extrabold tracking-[-0.03em] text-navy">
          {termLabel}
        </p>
        <p className="text-xs text-muted min-[820px]:whitespace-nowrap">{meta}</p>
      </div>
    </div>
  );
}

export function LeadershipBanner({ officers }: { officers: CouncilOfficer[] }) {
  return (
    <section
      aria-label="Council leadership"
      className="grid grid-cols-1 overflow-hidden rounded-panel bg-linear-90 from-navy to-forest text-white shadow-elevated min-[820px]:grid-cols-3"
    >
      {officers.map((officer) => (
        <div
          key={officer.title}
          className="border-white/10 px-6 py-5.5 not-last:border-b min-[820px]:not-last:border-r min-[820px]:not-last:border-b-0"
        >
          <p className="text-[10.5px] font-bold tracking-[0.13em] text-white/60 uppercase">
            {officer.title}
          </p>
          <p className="mt-1.5 text-lg leading-tight font-bold">{officer.name}</p>
        </div>
      ))}
    </section>
  );
}
