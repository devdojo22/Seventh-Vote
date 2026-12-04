import { SourceLink } from '@/components/SourceLink';
import { EmptyState } from '@/components/ui/EmptyState';
import { ArrowUpRightIcon } from '@/components/ui/icons';
import { RECORD_OUTCOME_LABELS, RECORD_TYPE_LABELS } from '@/data/dossier-options';
import { isHttpUrl } from '@/lib/url';
import type { KeyVote } from '@/types/member';
import type { RecordOutcome } from '@/types/dossier';

const OUTCOME_CLASSES: Record<Exclude<RecordOutcome, 'none'>, string> = {
  yes: 'text-pine',
  no: 'text-brick',
  abstain: 'text-navy/70',
  support_signal: 'text-steel',
};

function RecordMeta({ record }: { record: KeyVote }) {
  const { outcome, record_type: type } = record;
  if (!outcome && !type) {
    return <p className="text-xs text-muted">{record.position}</p>;
  }
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs">
      {outcome && outcome !== 'none' && (
        <>
          <span className={`font-bold ${OUTCOME_CLASSES[outcome]}`}>
            {RECORD_OUTCOME_LABELS[outcome]}
          </span>
          {type && (
            <span aria-hidden="true" className="text-muted/60">
              ·
            </span>
          )}
        </>
      )}
      {type && <span className="text-muted">{RECORD_TYPE_LABELS[type]}</span>}
    </p>
  );
}

export function KeyRecordTimeline({ records }: { records: KeyVote[] }) {
  return (
    <section
      aria-labelledby="key-record-title"
      className="rounded-2xl border border-line bg-white p-5 font-jakarta shadow-card sm:p-6"
    >
      <h3
        id="key-record-title"
        className="mb-5 text-lg font-extrabold tracking-[-0.02em] text-navy"
      >
        Key record
      </h3>

      {records.length === 0 ? (
        <EmptyState>No key record items yet.</EmptyState>
      ) : (
        <ol className="relative space-y-7 before:absolute before:top-2 before:bottom-2 before:left-[3.5px] before:w-px before:bg-line">
          {records.map((record) => (
            <li key={record.id} className="relative pl-6">
              <span
                aria-hidden="true"
                className="absolute top-1 left-0 size-2 rounded-full bg-gold ring-4 ring-white"
              />
              <div className="space-y-1.5">
                {(record.date_label ?? record.date) && (
                  <p className="text-[11.5px] font-semibold text-muted">
                    {record.date_label ?? record.date}
                  </p>
                )}
                <h4 className="text-[14.5px] leading-snug font-bold text-navy">{record.item}</h4>
                <RecordMeta record={record} />
                {record.description && (
                  <p className="text-[12.5px] leading-relaxed text-muted">{record.description}</p>
                )}
                <div className="pt-1 text-xs">
                  {isHttpUrl(record.source_url) ? (
                    <a
                      href={record.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={record.source_name}
                      className="inline-flex items-center gap-1 border-b border-gold pb-0.5 font-bold text-navy transition-colors hover:text-gold focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
                    >
                      View source
                      <ArrowUpRightIcon className="size-3" />
                    </a>
                  ) : (
                    <span className="text-muted">
                      <SourceLink name={record.source_name} url={record.source_url} />
                    </span>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
