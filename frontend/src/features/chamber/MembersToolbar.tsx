import type { ComponentType } from 'react';
import { Link } from 'react-router';
import { Checkbox } from '@/components/ui/Checkbox';
import { CONTROL_CLASS } from '@/components/ui/Field';
import { INPUT_ICON_CLASS } from '@/components/ui/IconInput';
import {
  ArrowRightIcon,
  ChevronDownIcon,
  GridIcon,
  ListIcon,
  SearchIcon,
  type IconProps,
} from '@/components/ui/icons';
import { PRIMARY_LINK_CLASS } from '@/components/ui/link-classes';
import {
  MEMBER_SORTS,
  type MemberSortKey,
  type MemberView,
  type PostureCount,
  type PostureFilter,
} from './member-filters';

const SESSION_PATH = '/session';

const SEGMENT_GROUP_CLASS =
  'flex max-w-full shrink-0 gap-0.5 overflow-x-auto rounded-xl bg-paper p-1';

function segmentClass(selected: boolean): string {
  return `inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 text-[13px] whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none ${
    selected
      ? 'bg-white font-semibold text-navy shadow-card'
      : 'font-medium text-muted hover:text-navy'
  }`;
}

const VIEWS: { id: MemberView; name: string; Icon: ComponentType<IconProps> }[] = [
  { id: 'grid', name: 'grid', Icon: GridIcon },
  { id: 'list', name: 'list', Icon: ListIcon },
];

interface MembersToolbarProps {
  total: number;
  postures: PostureCount[];
  query: string;
  onQueryChange: (query: string) => void;
  posture: PostureFilter;
  onPostureChange: (posture: PostureFilter) => void;
  draftsOnly: boolean;
  onDraftsOnlyChange: (draftsOnly: boolean) => void;
  sort: MemberSortKey;
  onSortChange: (sort: MemberSortKey) => void;
  view: MemberView;
  onViewChange: (view: MemberView) => void;
}

export function MembersToolbar({
  total,
  postures,
  query,
  onQueryChange,
  posture,
  onPostureChange,
  draftsOnly,
  onDraftsOnlyChange,
  sort,
  onSortChange,
  view,
  onViewChange,
}: MembersToolbarProps) {
  const filters: { id: PostureFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: total },
    ...postures.map((p) => ({ id: p.posture, label: p.label, count: p.count })),
  ];

  return (
    <div className="space-y-3">
      <h2 className="font-display text-xl font-bold tracking-tight text-navy sm:text-2xl">
        Members <span className="ml-1 font-sans text-lg font-medium text-muted">{total}</span>
      </h2>

      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-white p-3 shadow-card">
        <div className="group relative w-full sm:w-52">
          <label htmlFor="member-search" className="sr-only">
            Search members
          </label>
          <SearchIcon className={INPUT_ICON_CLASS} />
          <input
            id="member-search"
            type="search"
            placeholder="Search name, district, committee"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            className={`${CONTROL_CLASS} pl-11`}
          />
        </div>

        <div role="group" aria-label="Filter by mayor posture" className={SEGMENT_GROUP_CLASS}>
          {filters.map((f) => {
            const selected = f.id === posture;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onPostureChange(f.id)}
                className={segmentClass(selected)}
              >
                {f.label}
                <span
                  className={`text-[11px] tabular-nums ${selected ? 'font-semibold text-navy' : 'font-medium text-muted'}`}
                >
                  {f.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 lg:ml-auto">
          <Checkbox
            label="Drafts only"
            checked={draftsOnly}
            onChange={(e) => onDraftsOnlyChange(e.target.checked)}
            className="shrink-0 items-center rounded-xl border border-line bg-white px-3.5 py-2.5 text-sm font-semibold text-navy transition-colors hover:border-navy/25 [&_input]:mt-0"
          />

          <div className="relative w-36 shrink-0">
            <label
              htmlFor="member-sort"
              className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-sm text-muted"
            >
              Sort
            </label>
            <select
              id="member-sort"
              className={`${CONTROL_CLASS} cursor-pointer appearance-none pr-9 pl-12 font-semibold text-navy`}
              value={sort}
              onChange={(e) => onSortChange(e.target.value as MemberSortKey)}
            >
              {MEMBER_SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-navy" />
          </div>

          <div role="group" aria-label="Layout" className={SEGMENT_GROUP_CLASS}>
            {VIEWS.map(({ id, name, Icon }) => {
              const selected = id === view;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`${name} view`}
                  title={`${name} view`}
                  onClick={() => onViewChange(id)}
                  className={`${segmentClass(selected)} px-2.5`}
                >
                  <Icon className="size-4" />
                </button>
              );
            })}
          </div>

          <span aria-hidden="true" className="hidden h-8 w-px bg-line sm:block" />

          <Link to={SESSION_PATH} className={`${PRIMARY_LINK_CLASS} gap-1.5! px-4!`}>
            Test agenda
            <ArrowRightIcon className="size-4" />
          </Link>
        </div>
      </div>
    </div>
  );
}
