import { EmptyState } from '@/components/ui/EmptyState';
import { useDossierAccess } from '@/features/dossiers/use-dossier-access';
import { useCurrentOfficers } from '@/features/leadership/use-current-officers';
import { useAppStore } from '@/stores/app-store';
import { useCouncilStore } from '@/stores/council-store';
import { useMemo, useState } from 'react';
import { approvalSummary, councilTermMeta } from './chamber-summary';
import { ChamberHeader } from './ChamberHeader';
import { DossierApprovalCard } from './DossierApprovalCard';
import { MemberCard } from './MemberCard';
import {
  filterMembers,
  postureCounts,
  type MemberSortKey,
  type MemberView,
  type PostureFilter,
} from './member-filters';
import { MemberRow } from './MemberRow';
import { MembersToolbar } from './MembersToolbar';

export function ChamberPage() {
  const members = useCouncilStore((s) => s.members);
  const config = useCouncilStore((s) => s.config);
  const openMember = useAppStore((s) => s.openMember);
  const officers = useCurrentOfficers();
  const approval = useMemo(() => approvalSummary(members), [members]);
  const dossierAccess = useDossierAccess();
  const [query, setQuery] = useState('');
  const [posture, setPosture] = useState<PostureFilter>('all');
  const [draftsOnly, setDraftsOnly] = useState(false);
  const [sort, setSort] = useState<MemberSortKey>('district');
  const [view, setView] = useState<MemberView>('grid');
  const postures = useMemo(() => postureCounts(members), [members]);
  const visible = useMemo(
    () => filterMembers(members, { query, posture, draftsOnly, sort }),
    [members, query, posture, draftsOnly, sort],
  );

  return (
    <section className="space-y-8">
      <div className="space-y-5 font-jakarta">
        <ChamberHeader
          councilName={config.councilName}
          termLabel={config.termLabel}
          termMeta={councilTermMeta(config.seatCount, members)}
          officers={officers}
        />
        {approval.total > 0 && (
          <DossierApprovalCard summary={approval} canReview={dossierAccess.canView} />
        )}
      </div>

      <div className="space-y-4">
        <MembersToolbar
          total={members.length}
          postures={postures}
          query={query}
          onQueryChange={setQuery}
          posture={posture}
          onPostureChange={setPosture}
          draftsOnly={draftsOnly}
          onDraftsOnlyChange={setDraftsOnly}
          sort={sort}
          onSortChange={setSort}
          view={view}
          onViewChange={setView}
        />
        {visible.length === 0 ? (
          <EmptyState title="No matching members">
            Try a different name, district, committee or filter.
          </EmptyState>
        ) : view === 'grid' ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {visible.map((m) => (
              <MemberCard key={m.id} member={m} onOpen={openMember} />
            ))}
          </div>
        ) : (
          <ul
            aria-label="Members"
            className="divide-y divide-line2 overflow-hidden rounded-2xl border border-line bg-white shadow-card"
          >
            {visible.map((m) => (
              <li key={m.id}>
                <MemberRow member={m} onOpen={openMember} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
