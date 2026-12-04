import { useId, useState } from 'react';
import { SourceLink } from '@/components/SourceLink';
import { EmptyState } from '@/components/ui/EmptyState';
import { ArrowUpRightIcon, ChevronDownIcon, MessageIcon } from '@/components/ui/icons';
import { CATEGORY_LABELS } from '@/data/agenda';
import { STANCE_LABEL_CLASSES, STANCE_LABEL_LABELS } from '@/data/dossier-options';
import { isHttpUrl } from '@/lib/url';
import type { IssuePosition, Member } from '@/types/member';
import type { CategoryId } from '@/types/simulation';

const PILL_BUTTON_CLASS =
  'inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-line bg-white px-3.5 py-1.5 text-xs font-semibold text-navy shadow-card transition-colors hover:border-navy/25 hover:bg-paper focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none';

function issueLabel(key: string): string {
  return key in CATEGORY_LABELS ? CATEGORY_LABELS[key as CategoryId] : key.replace(/_/g, ' ');
}

export function IssuePositions({ member }: { member: Member }) {
  const positions = Object.entries(member.issue_positions);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const allOpen = positions.length > 0 && positions.every(([key]) => open.has(key));

  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <section aria-labelledby="issue-positions-title" className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h3
          id="issue-positions-title"
          className="flex items-baseline gap-3 font-jakarta text-xl font-extrabold tracking-[-0.02em] text-navy"
        >
          Issue positions
          <span className="text-[13px] font-medium tracking-normal text-muted">
            {positions.length} {positions.length === 1 ? 'issue' : 'issues'}
          </span>
        </h3>
        {positions.length > 0 && (
          <button
            type="button"
            className={PILL_BUTTON_CLASS}
            onClick={() => setOpen(allOpen ? new Set() : new Set(positions.map(([key]) => key)))}
          >
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>

      {positions.length > 0 ? (
        <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-white shadow-card">
          {positions.map(([key, position]) => (
            <IssueRow
              key={key}
              title={issueLabel(key)}
              position={position}
              expanded={open.has(key)}
              onToggle={() => toggle(key)}
            />
          ))}
        </ul>
      ) : (
        <EmptyState>No sourced positions found.</EmptyState>
      )}
    </section>
  );
}

interface IssueRowProps {
  title: string;
  position: IssuePosition;
  expanded: boolean;
  onToggle: () => void;
}

function IssueRow({ title, position, expanded, onToggle }: IssueRowProps) {
  const panelId = useId();
  const label = position.stance_label;

  return (
    <li className="font-jakarta">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggle}
        className={`group flex w-full cursor-pointer items-start gap-4 px-5 py-4 text-left transition-colors focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none focus-visible:ring-inset ${
          expanded ? 'bg-paper/70' : 'hover:bg-paper/50'
        }`}
      >
        <span className="min-w-0 flex-1 space-y-1.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-base font-bold text-navy capitalize">{title}</span>
            {label && (
              <span
                className={`rounded-full px-2.5 py-1 text-[11.5px] leading-none font-semibold ${STANCE_LABEL_CLASSES[label]}`}
              >
                {STANCE_LABEL_LABELS[label]}
              </span>
            )}
          </span>
          {!expanded && (
            <span className="line-clamp-2 text-[13px] leading-relaxed text-muted">
              {position.stance}
            </span>
          )}
        </span>
        <span
          aria-hidden="true"
          className={`grid size-8 shrink-0 place-items-center rounded-full transition-colors ${
            expanded ? 'bg-navy text-white' : 'bg-paper text-muted group-hover:text-navy'
          }`}
        >
          <ChevronDownIcon
            className={`size-4 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {expanded && (
        <div
          id={panelId}
          className="space-y-4 px-5 pt-3 pb-5 text-[13.5px] leading-relaxed text-ink/85"
        >
          <p>
            <strong className="font-bold text-navy">Stance.</strong> {position.stance}
          </p>
          {position.evidence && (
            <div className="rounded-xl border border-line bg-paper p-4">
              <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold tracking-[0.1em] text-gold uppercase">
                <MessageIcon className="size-3.5" />
                Evidence
              </p>
              <p className="text-[13px] text-ink/75">{position.evidence}</p>
            </div>
          )}
          {isHttpUrl(position.source_url) ? (
            <a
              href={position.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className={PILL_BUTTON_CLASS}
              title={position.source_name}
            >
              View source
              <ArrowUpRightIcon className="size-3.5" />
            </a>
          ) : (
            <p className="text-xs text-muted">
              <SourceLink name={position.source_name} url={position.source_url} />
            </p>
          )}
        </div>
      )}
    </li>
  );
}
