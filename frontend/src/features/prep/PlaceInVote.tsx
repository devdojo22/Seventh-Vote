import { Card } from '@/components/ui/Card';
import type { StanceLabel } from '@/types/simulation';
import { placeFacts, placeNote, type MemberPlace } from './prep-brief';

export function PlaceInVote({
  place,
  freshStance,
}: {
  place: MemberPlace;
  freshStance: StanceLabel;
}) {
  const note = placeNote(place, freshStance);
  return (
    <Card padded={false} className="space-y-4 p-5 sm:p-6">
      <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <span className="block text-[11px] font-bold tracking-[0.16em] text-gold uppercase">
            Their place in the vote
          </span>
          <h3 className="mt-1.5 font-display text-[17px] font-bold text-navy">{place.whipTitle}</h3>
          <p className="mt-1 truncate text-xs text-muted">From the session: {place.sessionTitle}</p>
        </div>
        <div className="shrink-0 rounded-xl bg-paper px-4 py-2.5 text-center">
          <strong className="block font-display text-2xl leading-none font-bold text-navy">
            {place.likely} / {place.target}
          </strong>
          <span className="mt-1 block text-[11px] font-semibold text-navy/80">
            counted · target
          </span>
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {placeFacts(place).map((fact) => (
          <div key={fact.label} className="rounded-xl border border-line px-4 py-3">
            <dt className="text-[11px] font-bold tracking-wide text-muted uppercase">
              {fact.label}
            </dt>
            <dd className="mt-1 text-[13px] font-semibold text-navy">{fact.value}</dd>
          </div>
        ))}
      </dl>

      {note && <p className="rounded-xl bg-amber-bg px-4 py-3 text-xs text-amber">{note}</p>}
    </Card>
  );
}
