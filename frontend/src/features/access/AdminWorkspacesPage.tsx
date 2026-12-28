import { useCallback, useEffect, useState, type DragEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Callout } from '@/components/ui/Callout';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Loader } from '@/components/ui/Loader';
import { ArchiveIcon, ChevronDownIcon, PencilIcon } from '@/components/ui/icons';
import { SectionHeading } from '@/components/ui/SectionHeading';
import { formatLocalDate } from '@/lib/date-format';
import { useAppStore } from '@/stores/app-store';
import { useCurrentUser } from '@/stores/auth-session-store';
import { listAllWorkspaces, restoreWorkspace, type AdminWorkspace } from './access-api';
import { describeAccessError } from './access-errors';
import { AffiliateSeatUsage } from './AffiliateSeatUsage';
import { CreateWorkspaceForm } from './CreateWorkspaceForm';
import { SeatLimitDialog } from './SeatLimitDialog';
import {
  ArchiveWorkspaceDialog,
  DeleteWorkspaceDialog,
  DesignatePrincipalDialog,
} from './WorkspaceDialogs';

const LINK_BUTTON_CLASS =
  'inline-flex cursor-pointer items-center justify-center rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-navy shadow-card transition-colors hover:border-navy/25 hover:bg-paper focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none';

const DANGER_LINK_BUTTON_CLASS =
  'inline-flex cursor-pointer items-center justify-center rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-brick shadow-card transition-colors hover:border-brick/40 hover:bg-paper focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none';

type PendingAction = {
  kind: 'designate' | 'archive' | 'delete' | 'seats';
  workspace: AdminWorkspace;
};

function WorkspaceCard({
  workspace,
  actions,
  seatAction,
}: {
  workspace: AdminWorkspace;
  actions: ReactNode;
  seatAction?: ReactNode;
}) {
  return (
    <Card padded={false} className="overflow-hidden">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:px-6">
        <WorkspaceSummary workspace={workspace} />
        <div className="flex flex-col gap-2 sm:flex-row">{actions}</div>
      </div>
      <div className="border-t border-line bg-paper/60 px-5 py-4 sm:px-6">
        <AffiliateSeatUsage seats={workspace.affiliateSeats} action={seatAction} />
      </div>
    </Card>
  );
}

function countNote(count: number): string {
  return `${count} workspace${count === 1 ? '' : 's'}`;
}

function WorkspaceSummary({ workspace }: { workspace: AdminWorkspace }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-navy">{workspace.name}</span>
        {workspace.archivedAt && <Badge>Archived {formatLocalDate(workspace.archivedAt)}</Badge>}
      </div>
      <div className="text-xs text-muted">
        {workspace.slug} · {workspace.memberCount} member
        {workspace.memberCount === 1 ? '' : 's'}
      </div>
      <div className="mt-1 text-xs text-muted">
        Principal:{' '}
        {workspace.principal ? (
          <strong className="text-navy">
            {workspace.principal.name ?? workspace.principal.email}
          </strong>
        ) : (
          <span className="font-semibold text-amber">not designated yet</span>
        )}
      </div>
    </div>
  );
}

export function AdminWorkspacesPage() {
  const user = useCurrentUser();
  const showToast = useAppStore((s) => s.showToast);
  const [workspaces, setWorkspaces] = useState<AdminWorkspace[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!user.isSuperAdmin) return;
    let active = true;
    listAllWorkspaces()
      .then((list) => {
        if (!active) return;
        setWorkspaces(list);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (active) setLoadError(describeAccessError(error));
      });
    return () => {
      active = false;
    };
  }, [user.isSuperAdmin, version]);

  const closeDialog = useCallback(() => setPending(null), []);

  const activeWorkspaces = workspaces?.filter((workspace) => workspace.archivedAt === null) ?? null;
  const archivedWorkspaces =
    workspaces?.filter((workspace) => workspace.archivedAt !== null) ?? null;

  const finishAction = (message: string) => {
    setActionError(null);
    closeDialog();
    showToast(message);
    load();
  };

  const restore = async (workspace: AdminWorkspace) => {
    setRestoringId(workspace.id);
    setActionError(null);
    try {
      await restoreWorkspace(workspace.id);
      showToast('Workspace restored');
      load();
    } catch (caught) {
      setActionError(describeAccessError(caught));
    } finally {
      setRestoringId(null);
    }
  };

  const [dragged, setDragged] = useState<AdminWorkspace | null>(null);
  const [dropZone, setDropZone] = useState<'active' | 'archive' | null>(null);

  const draggable = (workspace: AdminWorkspace) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.setData('text/plain', workspace.id);
      event.dataTransfer.effectAllowed = 'move';
      setDragged(workspace);
    },
    onDragEnd: () => {
      setDragged(null);
      setDropZone(null);
    },
    className: `min-w-0 cursor-grab active:cursor-grabbing ${dragged?.id === workspace.id ? 'opacity-50' : ''}`,
  });

  const dropTarget = (zone: 'active' | 'archive', onDrop: (workspace: AdminWorkspace) => void) => {
    const accepts = dragged !== null && (dragged.archivedAt === null) === (zone === 'archive');
    return {
      onDragOver: (event: DragEvent) => {
        if (!accepts) return;
        event.preventDefault();
        setDropZone(zone);
      },
      onDragLeave: (event: DragEvent) => {
        if (!(
          event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
        )) {
          setDropZone(null);
        }
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        if (dragged && accepts) onDrop(dragged);
        setDragged(null);
        setDropZone(null);
      },
    };
  };
  const dropHighlight = (zone: 'active' | 'archive') =>
    dropZone === zone ? 'ring-2 ring-gold ring-offset-2' : '';

  const header = (
    <PageHeader
      eyebrow="Platform administration"
      title="Workspaces"
      description="Create workspaces, designate each one’s Principal, set Affiliate seat limits, and archive, restore or delete them. Your access to workspaces is recorded in the audit log."
    />
  );

  if (!user.isSuperAdmin) {
    return (
      <section className="space-y-8">
        {header}
        <Callout title="Not available">This page is for platform administrators.</Callout>
      </section>
    );
  }

  return (
    <section className="space-y-8">
      {header}
      <CreateWorkspaceForm onCreated={load} />

      {loadError && (
        <Callout title="Workspaces couldn’t be loaded">
          {loadError}{' '}
          <button type="button" className="font-semibold underline" onClick={load}>
            Try again
          </button>
        </Callout>
      )}

      {workspaces === null && !loadError && <Loader label="Loading workspaces…" />}

      {actionError && <Callout title="That didn’t work">{actionError}</Callout>}

      {activeWorkspaces && (
        <div
          {...dropTarget('active', (workspace) => void restore(workspace))}
          className={`space-y-3 rounded-2xl transition-shadow ${dropHighlight('active')}`}
        >
          <SectionHeading title="Workspaces" note={countNote(activeWorkspaces.length)} />
          {activeWorkspaces.length === 0 ? (
            <EmptyState>No active workspaces.</EmptyState>
          ) : (
            <ul className="grid grid-cols-1 gap-3">
              {activeWorkspaces.map((workspace) => (
                <li key={workspace.id} {...draggable(workspace)}>
                  <WorkspaceCard
                    workspace={workspace}
                    actions={
                      <>
                        <button
                          type="button"
                          className={LINK_BUTTON_CLASS}
                          onClick={() => setPending({ kind: 'designate', workspace })}
                        >
                          {workspace.principal ? 'Transfer Principal' : 'Designate Principal'}
                        </button>
                        <Link
                          to={`/workspaces/${workspace.id}/members`}
                          className={LINK_BUTTON_CLASS}
                        >
                          Members
                        </Link>
                        <button
                          type="button"
                          className={LINK_BUTTON_CLASS}
                          onClick={() => setPending({ kind: 'archive', workspace })}
                        >
                          Archive
                        </button>
                      </>
                    }
                    seatAction={
                      <button
                        type="button"
                        className={`${LINK_BUTTON_CLASS} gap-1.5`}
                        onClick={() => setPending({ kind: 'seats', workspace })}
                      >
                        <PencilIcon className="size-3.5" />
                        Edit Seat Limit
                      </button>
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {archivedWorkspaces && (
        <div
          {...dropTarget('archive', (workspace) => setPending({ kind: 'archive', workspace }))}
          className={`rounded-2xl transition-shadow ${dropHighlight('archive')}`}
        >
          <Card padded={false} className="overflow-hidden">
            <button
              type="button"
              aria-expanded={archiveOpen}
              aria-controls="archive-box-panel"
              onClick={() => setArchiveOpen((open) => !open)}
              className="flex w-full cursor-pointer items-center gap-4 p-5 text-left transition-colors hover:bg-paper focus-visible:ring-2 focus-visible:ring-navy focus-visible:outline-none focus-visible:ring-inset sm:p-6"
            >
              <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-line bg-paper text-navy">
                <ArchiveIcon className="size-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-lg font-bold text-navy">Archive box</span>
                  <Badge>{countNote(archivedWorkspaces.length)}</Badge>
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                  {dropZone === 'archive'
                    ? 'Release to archive this workspace.'
                    : `${archiveOpen ? 'Hide' : 'Show'} archived workspaces, or drag a workspace here to archive it.`}
                </span>
              </span>
              <ChevronDownIcon
                className={`size-5 shrink-0 text-muted transition-transform duration-200 ${archiveOpen ? 'rotate-180' : ''}`}
              />
            </button>
            {archiveOpen && (
              <div
                id="archive-box-panel"
                className="animate-fade-in border-t border-line bg-paper/60 p-4 sm:p-5"
              >
                {archivedWorkspaces.length === 0 ? (
                  <EmptyState>The archive box is empty.</EmptyState>
                ) : (
                  <ul className="grid grid-cols-1 gap-3">
                    {archivedWorkspaces.map((workspace) => (
                      <li key={workspace.id} {...draggable(workspace)}>
                        <WorkspaceCard
                          workspace={workspace}
                          actions={
                            <>
                              <button
                                type="button"
                                className={LINK_BUTTON_CLASS}
                                disabled={restoringId === workspace.id}
                                aria-busy={restoringId === workspace.id}
                                onClick={() => void restore(workspace)}
                              >
                                {restoringId === workspace.id ? 'Restoring…' : 'Restore'}
                              </button>
                              <button
                                type="button"
                                className={DANGER_LINK_BUTTON_CLASS}
                                onClick={() => setPending({ kind: 'delete', workspace })}
                              >
                                Delete permanently
                              </button>
                            </>
                          }
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Card>
        </div>
      )}

      {pending?.kind === 'designate' && (
        <DesignatePrincipalDialog
          workspace={pending.workspace}
          onClose={closeDialog}
          onDone={finishAction}
        />
      )}
      {pending?.kind === 'archive' && (
        <ArchiveWorkspaceDialog
          workspace={pending.workspace}
          onClose={closeDialog}
          onDone={finishAction}
        />
      )}
      {pending?.kind === 'seats' && (
        <SeatLimitDialog
          workspace={pending.workspace}
          onClose={closeDialog}
          onDone={finishAction}
        />
      )}
      {pending?.kind === 'delete' && (
        <DeleteWorkspaceDialog
          workspace={pending.workspace}
          onClose={closeDialog}
          onDone={finishAction}
        />
      )}
    </section>
  );
}
