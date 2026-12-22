import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { StancePill } from '@/components/StancePill';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Loader } from '@/components/ui/Loader';
import { RadioPillGroup } from '@/components/ui/RadioPillGroup';
import { formatDateTime } from '@/features/dossiers/dossier-format';
import { LoadError } from '@/features/dossiers/DossierStates';
import { SMALL_BUTTON_CLASS } from '@/features/dossiers/link-classes';
import { useLoad } from '@/features/dossiers/use-load';
import {
  listSimulations,
  type SimulationKind,
  type SimulationRunList,
  type SimulationRunSummary,
} from '@/features/simulation/simulation-api';
import { describeSimulationError } from '@/features/simulation/simulation-errors';
import { useAppStore } from '@/stores/app-store';
import { kindLabel } from './history-labels';

type KindFilter = 'all' | SimulationKind;

const FILTER_OPTIONS: { value: KindFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'session', label: 'Council sessions' },
  { value: 'prep', label: '1-on-1 Prep' },
];

/** Later pages, kept with the first page they follow so a new filter starts over. */
interface MorePages {
  first: SimulationRunList;
  runs: SimulationRunSummary[];
  next: string | null;
}

export function HistoryPage() {
  const [filter, setFilter] = useState<KindFilter>('all');
  const kind = filter === 'all' ? undefined : filter;
  const fetchFirst = useCallback(() => listSimulations({ kind }), [kind]);
  const { loaded, reload } = useLoad(fetchFirst);
  const [more, setMore] = useState<MorePages | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const showToast = useAppStore((s) => s.showToast);

  const first = loaded.state === 'ready' ? loaded.data : null;
  const extra = first && more?.first === first ? more : null;
  const runs = first ? [...first.results, ...(extra?.runs ?? [])] : [];
  const next = extra ? extra.next : (first?.next ?? null);

  const loadMore = async () => {
    if (!first || !next) return;
    setLoadingMore(true);
    try {
      const page = await listSimulations({ kind, before: next });
      setMore({ first, runs: [...(extra?.runs ?? []), ...page.results], next: page.next });
    } catch (error) {
      showToast(describeSimulationError(error));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section className="space-y-8">
      <PageHeader
        eyebrow="History"
        title="Saved runs"
        description="Every council session and 1-on-1 Prep run in this workspace, newest first, as it was saved at the time."
      />

      <RadioPillGroup
        legend="Show"
        name="history-kind"
        options={FILTER_OPTIONS}
        value={filter}
        onChange={setFilter}
      />

      {loaded.state === 'loading' && <Loader label="Loading saved runs…" />}
      {loaded.state === 'error' && (
        <LoadError
          title="Saved runs couldn’t be loaded"
          message={loaded.message}
          onRetry={reload}
        />
      )}
      {loaded.state === 'ready' && runs.length === 0 && (
        <EmptyState title="No saved runs yet">
          Runs from Council Session and 1-on-1 Prep will be listed here.
        </EmptyState>
      )}
      {runs.length > 0 && (
        <ol className="grid gap-3" aria-label="Saved runs">
          {runs.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </ol>
      )}
      {next && (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            onClick={() => void loadMore()}
            disabled={loadingMore}
            aria-busy={loadingMore}
          >
            {loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </section>
  );
}

function RunRow({ run }: { run: SimulationRunSummary }) {
  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4 shadow-card sm:flex-row sm:items-center sm:p-5">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{kindLabel(run.kind)}</Badge>
          <span className="text-xs text-muted">{formatDateTime(run.createdAt)}</span>
        </div>
        <p className="font-semibold wrap-break-word text-navy">{run.title}</p>
        {run.member ? (
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink/80">
            <span>{run.member.memberName}</span>
            <StancePill stance={run.member.stance} />
            <span className="text-muted">{run.member.confidence} confidence</span>
          </div>
        ) : (
          <p className="text-[13px] text-muted">
            {run.memberCount} {run.memberCount === 1 ? 'member read' : 'member reads'}
          </p>
        )}
      </div>
      <Link to={`/history/${run.id}`} className={`${SMALL_BUTTON_CLASS} self-start sm:self-center`}>
        View
      </Link>
    </li>
  );
}
