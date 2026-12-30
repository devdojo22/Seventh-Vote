import { useCallback, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { BackLink } from '@/components/BackLink';
import { PageHeader } from '@/components/PageHeader';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Card } from '@/components/ui/Card';
import { PRIMARY_LINK_CLASS } from '@/components/ui/link-classes';
import { Loader } from '@/components/ui/Loader';
import { ArchiveIcon, PencilIcon } from '@/components/ui/icons';
import { LoadError } from '@/components/ui/LoadError';
import { moveTabFocus } from '@/components/ui/tab-keys';
import { formatDateTime } from '@/lib/date-format';
import { useLoad } from '@/lib/use-load';
import { useAppStore } from '@/stores/app-store';
import { useCurrentUser } from '@/stores/auth-session-store';
import {
  archiveDossier,
  dossierHref,
  dossierRef,
  getDossier,
  restoreDossier,
  setReviewStatus,
  type DossierDetail,
} from './dossier-api';
import { ArchivedBadge, ReviewStatusBadge, UnreviewedBadge, VersionBadge } from './DossierBadges';
import { DossierContentView } from './DossierContentView';
import { ApproveDialog, ArchiveDossierDialog, SendBackDialog } from './DossierDialogs';
import { describeDossierError } from './dossier-errors';
import { ArchiveHistory, ReviewHistory, VersionHistory } from './DossierHistory';
import { DossierNotAvailable } from './DossierStates';
import { EvidenceTab } from './EvidenceList';
import {
  REVIEW_ACTION_DONE,
  REVIEW_ACTION_LABELS,
  REVIEW_ACTION_TARGETS,
  opensDialog,
  reviewActionsFor,
  reviewFailure,
  withdrawBlockedReason,
  type ReviewAction,
} from './review-actions';

type DialogKind = 'approve' | 'sendBack' | 'archive';
import { useAuthorName, useDossierAccess } from './use-dossier-access';

const TABS = [
  { id: 'profile', label: 'Profile' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'versions', label: 'Version history' },
  { id: 'review', label: 'Review history' },
  { id: 'archive', label: 'Archive history' },
] as const;
type TabId = (typeof TABS)[number]['id'];

function isTab(value: string | null): value is TabId {
  return TABS.some((t) => t.id === value);
}

function DossierView({ dossier, onChanged }: { dossier: DossierDetail; onChanged: () => void }) {
  const navigate = useNavigate();
  const access = useDossierAccess();
  const user = useCurrentUser();
  const authorName = useAuthorName();
  const showToast = useAppStore((s) => s.showToast);
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [reviewing, setReviewing] = useState<ReviewAction | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  const openDialog = (kind: DialogKind) => {
    setDialogError(null);
    setDialog(kind);
  };

  const closeDialog = useCallback(() => {
    setDialog(null);
    setDialogError(null);
  }, []);

  const { member, currentVersion: version } = dossier;
  const canEdit = access.canEdit && !member.archived;
  const reviewActions = member.archived ? [] : reviewActionsFor(version, access, user.id);
  const withdrawBlocked = member.archived ? null : withdrawBlockedReason(version, access, user.id);
  const simulation = dossier.simulationVersion;
  const tabParam = params.get('tab');
  const tab: TabId = isTab(tabParam) ? tabParam : 'profile';
  const [visited, setVisited] = useState<ReadonlySet<TabId>>(() => new Set([tab]));
  const mounted = visited.has(tab) ? visited : new Set([...visited, tab]);
  const selectTab = (id: TabId) => {
    setVisited((current) => (current.has(id) ? current : new Set([...current, id])));
    setParams(id === 'profile' ? {} : { tab: id }, { replace: true });
  };

  const run = async (
    action: () => Promise<unknown>,
    done: string,
    after: () => void,
    onError?: (error: unknown) => boolean,
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setDialogError(null);
    try {
      await action();
      setDialog(null);
      showToast(done);
      after();
    } catch (error) {
      if (!onError?.(error)) setDialogError(describeDossierError(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const reloadAll = () => {
    setRevision((r) => r + 1);
    onChanged();
  };

  const onReview = (action: ReviewAction, note?: string) => {
    if (inFlight.current) return;
    setReviewing(action);
    void run(
      () => setReviewStatus(dossier.id, REVIEW_ACTION_TARGETS[action], version.versionNo, note),
      REVIEW_ACTION_DONE[action],
      () => {
        setReviewNotice(null);
        reloadAll();
      },
      (error) => {
        const failure = reviewFailure(action, error);
        if (failure === 'dialog') return false;
        setDialog(null);
        setReviewNotice(failure === 'refresh' ? null : describeDossierError(error));
        reloadAll();
        return true;
      },
    ).finally(() => setReviewing(null));
  };

  const onArchive = () =>
    void run(
      () => archiveDossier(dossier.id),
      'Dossier archived',
      () => {
        void navigate('/dossiers', { replace: true });
      },
    );

  const onRestore = () => void run(() => restoreDossier(dossier.id), 'Dossier restored', reloadAll);

  return (
    <section className="space-y-6">
      <BackLink to="/dossiers" label="All dossiers" />

      <PageHeader
        eyebrow="Member dossier"
        title={member.name}
        description={
          [member.district, member.leadershipRole].filter(Boolean).join(' · ') ||
          'No district recorded'
        }
        aside={
          (canEdit || reviewActions.length > 0) && (
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
              {reviewActions.map((action) => (
                <Button
                  key={action}
                  variant="secondary"
                  disabled={busy}
                  aria-busy={reviewing === action}
                  onClick={() => {
                    if (opensDialog(action)) openDialog(action);
                    else onReview(action);
                  }}
                >
                  {reviewing === action && !opensDialog(action)
                    ? 'Saving…'
                    : REVIEW_ACTION_LABELS[action]}
                </Button>
              ))}
              {canEdit && (
                <Link to={`${dossierHref(dossier)}/edit`} className={PRIMARY_LINK_CLASS}>
                  <PencilIcon className="size-4" />
                  Edit dossier
                </Link>
              )}
            </div>
          )
        }
      />

      {reviewNotice && (
        <Callout title="Review status not changed">
          <span role="alert">{reviewNotice}</span>
        </Callout>
      )}

      {withdrawBlocked && (
        <Callout title="You can’t withdraw this version">{withdrawBlocked}</Callout>
      )}

      {member.archived && (
        <Callout title="This dossier is archived">
          It is kept with its full history but can’t be edited, and it doesn’t appear in the dossier
          list or the council.
          {access.canEdit && ' Restore it to bring it back.'}
        </Callout>
      )}

      <Card padded={false} className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Avatar name={member.name} size="sm" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <ReviewStatusBadge status={version.status} />
              <VersionBadge number={version.versionNo} current />
              {member.archived && <ArchivedBadge />}
            </div>
            <p className="mt-1 truncate text-xs text-muted">
              Last saved {formatDateTime(version.createdAt)} by {authorName(version.createdBy)}
              {version.changeNote ? ` · “${version.changeNote}”` : ''}
            </p>
            {!member.archived && (
              <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                {simulation.basis === 'unreviewed' ? (
                  <>
                    <UnreviewedBadge />
                    No version has been approved yet, so the simulator uses this unreviewed version
                    until one is.
                  </>
                ) : simulation.versionNo === version.versionNo ? (
                  'The simulator uses this version.'
                ) : (
                  <>
                    The simulator uses approved version {simulation.versionNo}, not this version{' '}
                    {version.versionNo}, until this one is approved.
                  </>
                )}
              </p>
            )}
          </div>
        </div>
      </Card>

      <div
        role="tablist"
        aria-label="Dossier sections"
        onKeyDown={moveTabFocus}
        className="flex gap-1 overflow-x-auto rounded-xl border border-line bg-white p-1 shadow-card"
      >
        {TABS.map((t) => {
          const selected = t.id === tab;
          return (
            <button
              key={t.id}
              id={`tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={mounted.has(t.id) ? `panel-${t.id}` : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectTab(t.id)}
              className={`shrink-0 cursor-pointer rounded-lg px-3.5 py-2 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset ${
                selected
                  ? 'bg-navy text-white focus-visible:ring-gold'
                  : 'text-muted hover:bg-paper hover:text-navy focus-visible:ring-navy'
              }`}
            >
              {t.label}
              {t.id === 'versions' && (
                <span
                  className={`ml-1.5 rounded-full px-1.5 text-[11px] ${selected ? 'bg-white/15 text-gold2' : 'bg-paper text-muted'}`}
                >
                  {version.versionNo}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {TABS.map(({ id }) =>
        mounted.has(id) ? (
          <div
            key={id}
            id={`panel-${id}`}
            role="tabpanel"
            aria-labelledby={`tab-${id}`}
            hidden={id !== tab}
            className="animate-fade-in"
          >
            {id === 'profile' && <DossierContentView content={version} />}
            {id === 'evidence' && <EvidenceTab dossierId={dossier.id} />}
            {id === 'versions' && (
              <VersionHistory
                key={revision}
                dossierId={dossierRef(dossier)}
                authorName={authorName}
              />
            )}
            {id === 'review' && (
              <ReviewHistory key={revision} dossierId={dossier.id} authorName={authorName} />
            )}
            {id === 'archive' && (
              <ArchiveHistory key={revision} dossierId={dossier.id} authorName={authorName} />
            )}
          </div>
        ) : null,
      )}

      {canEdit && (
        <Card className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-lg font-bold text-navy">Archive dossier</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Removes it from the dossier list. Its versions and history are kept.
            </p>
          </div>
          <Button variant="secondary" onClick={() => openDialog('archive')}>
            <ArchiveIcon className="size-4 text-brick" />
            Archive
          </Button>
        </Card>
      )}

      {access.canEdit && member.archived && (
        <Card className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-lg font-bold text-navy">Restore dossier</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Puts it back in the dossier list and the council, and makes it editable again.
            </p>
            {dialog === null && dialogError && (
              <p role="alert" className="mt-2 text-xs font-semibold text-brick">
                {dialogError}
              </p>
            )}
          </div>
          <Button variant="secondary" onClick={onRestore} disabled={busy}>
            <ArchiveIcon className="size-4 text-pine" />
            {busy ? 'Restoring…' : 'Restore'}
          </Button>
        </Card>
      )}

      {dialog === 'approve' && (
        <ApproveDialog
          name={member.name}
          versionNo={version.versionNo}
          fromDraft={version.status === 'draft'}
          ownVersion={version.createdBy === user.id}
          replacesVersionNo={
            simulation.basis === 'approved' && simulation.versionNo !== version.versionNo
              ? simulation.versionNo
              : null
          }
          busy={busy}
          error={dialogError}
          onCancel={closeDialog}
          onConfirm={() => onReview('approve')}
        />
      )}
      {dialog === 'sendBack' && (
        <SendBackDialog
          name={member.name}
          versionNo={version.versionNo}
          busy={busy}
          error={dialogError}
          onCancel={closeDialog}
          onConfirm={(note) => onReview('sendBack', note)}
        />
      )}
      {dialog === 'archive' && (
        <ArchiveDossierDialog
          memberId={member.id}
          name={member.name}
          busy={busy}
          error={dialogError}
          onCancel={closeDialog}
          onConfirm={onArchive}
        />
      )}
    </section>
  );
}

function DossierLoader({ dossierId }: { dossierId: string }) {
  const fetchDossier = useCallback(() => getDossier(dossierId), [dossierId]);
  const { loaded, reload } = useLoad(fetchDossier, describeDossierError);

  if (loaded.state === 'loading') return <Loader label="Loading dossier…" />;
  if (loaded.state === 'error') {
    return (
      <section className="space-y-6">
        <BackLink to="/dossiers" label="All dossiers" />
        <LoadError title="Dossier couldn’t be loaded" message={loaded.message} onRetry={reload} />
      </section>
    );
  }
  return <DossierView dossier={loaded.data} onChanged={reload} />;
}

export function DossierPage() {
  const { dossierId = '' } = useParams();
  const access = useDossierAccess();

  if (!access.canView) return <DossierNotAvailable reason="no-access" />;
  return <DossierLoader dossierId={dossierId} />;
}
