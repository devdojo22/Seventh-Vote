import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Callout } from '@/components/ui/Callout';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ExternalLinkIcon, PencilIcon, PlusIcon, CloseIcon } from '@/components/ui/icons';
import { SMALL_BUTTON_CLASS } from '@/components/ui/link-classes';
import { Loader } from '@/components/ui/Loader';
import { LoadError } from '@/components/ui/LoadError';
import { LeadershipBanner } from '@/features/chamber/ChamberHeader';
import { formatCalendarDate } from '@/lib/date-format';
import { isHttpUrl } from '@/lib/url';
import { useAppStore } from '@/stores/app-store';
import { useCouncilStore } from '@/stores/council-store';
import {
  formatTerm,
  nextChangeDate,
  OFFICE_LABELS,
  officersOn,
  sortTerms,
  TERM_STATUS_LABELS,
  termStatus,
  todayIso,
  vacantOffices,
  type OfficerTerm,
  type TermStatus,
} from './council-leadership';
import { describeOfficerError } from './officer-errors';
import { createOfficer, deleteOfficer, listOfficers, updateOfficer } from './officers-api';
import { OfficerTermDialog, type MemberOption } from './OfficerTermDialog';
import { RemoveTermDialog } from './RemoveTermDialog';

const STATUS_BADGE_CLASSES: Record<TermStatus, string> = {
  current: 'bg-pine-bg text-pine',
  scheduled: 'bg-steel-bg text-steel',
  ended: 'border border-line bg-paper text-muted',
};

const TOGGLE_BASE =
  'min-h-10 cursor-pointer rounded-lg px-3.5 text-[13px] font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-navy focus-visible:ring-offset-2 focus-visible:outline-none';

type DialogState =
  | { mode: 'closed' }
  | { mode: 'add' }
  | { mode: 'edit'; term: OfficerTerm }
  | { mode: 'remove'; term: OfficerTerm };

export function CouncilLeadershipUnavailable({ workspaceName }: { workspaceName: string }) {
  return (
    <section aria-labelledby="leadership-title" className="space-y-4">
      <h2
        id="leadership-title"
        className="font-display text-2xl font-bold tracking-tight text-navy"
      >
        Council leadership
      </h2>
      <Callout>
        Council officers can only be shown for the workspace you’re working in. Switch to{' '}
        {workspaceName} to see or manage its officers.
      </Callout>
    </section>
  );
}

export function CouncilLeadershipSection({ canConfigure }: { canConfigure: boolean }) {
  const members = useCouncilStore((s) => s.members);
  const showToast = useAppStore((s) => s.showToast);
  const [terms, setTerms] = useState<OfficerTerm[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    listOfficers().then(
      (list) => {
        if (active) setTerms(list);
      },
      (error: unknown) => {
        if (active) setLoadError(describeOfficerError(error));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  const [dialog, setDialog] = useState<DialogState>({ mode: 'closed' });
  const [previewNext, setPreviewNext] = useState(false);

  const list = terms ?? [];
  const today = todayIso();
  const nextChange = nextChangeDate(list, today);
  const previewDate = previewNext && nextChange ? nextChange : today;
  const banner = officersOn(list, previewDate);
  const vacant = vacantOffices(list, previewDate);
  const sorted = sortTerms(list);

  const memberOptions: MemberOption[] = members.map((m) => ({
    id: m.uuid,
    name: m.name,
    district: m.district,
  }));
  const editedMemberId = dialog.mode === 'edit' ? dialog.term.memberId : null;
  for (const t of list) {
    if (t.memberArchived && t.memberId !== editedMemberId) continue;
    if (!memberOptions.some((o) => o.id === t.memberId)) {
      memberOptions.push({ id: t.memberId, name: t.memberName, district: '' });
    }
  }
  memberOptions.sort((a, b) => a.name.localeCompare(b.name));

  const closeDialog = useCallback(() => setDialog({ mode: 'closed' }), []);

  const save = async (term: OfficerTerm) => {
    const exists = term.id !== '';
    const saved = exists ? await updateOfficer(term.id, term) : await createOfficer(term);
    setTerms(exists ? list.map((t) => (t.id === saved.id ? saved : t)) : [...list, saved]);
    closeDialog();
    showToast(exists ? 'Officer term updated' : 'Officer added');
  };

  const remove = async (term: OfficerTerm) => {
    await deleteOfficer(term.id);
    setTerms(list.filter((t) => t.id !== term.id));
    closeDialog();
    showToast(`${term.memberName}’s ${OFFICE_LABELS[term.office]} term removed`);
  };

  return (
    <section aria-labelledby="leadership-title" className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="leadership-title"
            className="font-display text-2xl font-bold tracking-tight text-navy"
          >
            Council leadership
          </h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">
            Who holds each council office, and when. The Chamber shows whoever’s term covers today,
            so next year’s officers can be entered as soon as they’re announced.
          </p>
        </div>
        {canConfigure && (
          <button
            type="button"
            className={`${SMALL_BUTTON_CLASS} self-start sm:self-auto`}
            onClick={() => setDialog({ mode: 'add' })}
          >
            <PlusIcon className="size-3.5" />
            Add officer
          </button>
        )}
      </div>

      {loadError ? (
        <LoadError
          title="Council officers couldn’t be loaded"
          message={loadError}
          onRetry={() => {
            setLoadError(null);
            setAttempt((a) => a + 1);
          }}
        />
      ) : terms === null ? (
        <Loader label="Loading council officers…" />
      ) : terms.length === 0 ? (
        <EmptyState title="No council officers recorded">
          {canConfigure
            ? 'Add the Chair and Vice Chair to show them on the Chamber page.'
            : 'This workspace’s Principal hasn’t added any council officers yet.'}
        </EmptyState>
      ) : (
        <>
          <div className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-sm font-bold text-navy">What the Chamber page shows</h3>
              {nextChange && (
                <div
                  role="group"
                  aria-label="Preview date"
                  className="flex gap-1 self-start rounded-xl border border-line bg-white p-1 sm:self-auto"
                >
                  {[
                    { next: false, label: `Today · ${formatCalendarDate(today)}` },
                    { next: true, label: `From ${formatCalendarDate(nextChange)}` },
                  ].map((option) => {
                    const pressed = option.next === previewNext;
                    return (
                      <button
                        key={option.label}
                        type="button"
                        aria-pressed={pressed}
                        onClick={() => setPreviewNext(option.next)}
                        className={`${TOGGLE_BASE} ${pressed ? 'bg-navy text-white' : 'text-muted hover:text-navy'}`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <LeadershipBanner officers={banner} />
            {vacant.length > 0 && (
              <Callout>
                No {vacant.map((o) => OFFICE_LABELS[o]).join(' or ')} is set for{' '}
                {formatCalendarDate(previewDate)}. Add one if the council confirms it.
              </Callout>
            )}
          </div>

          <Card padded={false}>
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left text-[13.5px]">
                <caption className="sr-only">Council officer terms</caption>
                <thead>
                  <tr className="text-[11px] tracking-wide text-muted uppercase">
                    {['Office', 'Member', 'Shown as', 'Term', 'Source', 'Status'].map((h) => (
                      <th key={h} scope="col" className="border-b border-line px-4 py-3 font-bold">
                        {h}
                      </th>
                    ))}
                    {canConfigure && (
                      <th scope="col" className="border-b border-line px-4 py-3">
                        <span className="sr-only">Actions</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((term) => {
                    const status = termStatus(term, today);
                    return (
                      <tr key={term.id} className="border-b border-line2 last:border-b-0">
                        <td className="px-4 py-3.5 font-semibold text-navy">
                          {OFFICE_LABELS[term.office]}
                        </td>
                        <td className="px-4 py-3.5 text-ink">
                          {term.memberName}
                          {term.memberArchived && (
                            <Badge className="ml-2 border border-line bg-paper text-muted">
                              Archived
                            </Badge>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-ink">{term.title}</td>
                        <td className="px-4 py-3.5 whitespace-nowrap text-ink">
                          {formatTerm(term)}
                        </td>
                        <td className="px-4 py-3.5">
                          {isHttpUrl(term.sourceUrl) ? (
                            <a
                              href={term.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-steel underline decoration-steel/30 underline-offset-[3px] hover:text-navy"
                            >
                              {term.sourceLabel || 'Source'}
                              <ExternalLinkIcon className="size-3" />
                            </a>
                          ) : (
                            <span className="text-muted">{term.sourceLabel || '—'}</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <Badge className={STATUS_BADGE_CLASSES[status]}>
                            {TERM_STATUS_LABELS[status]}
                          </Badge>
                        </td>
                        {canConfigure && (
                          <td className="px-4 py-3.5">
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                className={SMALL_BUTTON_CLASS}
                                onClick={() => setDialog({ mode: 'edit', term })}
                                aria-label={`Edit ${term.memberName}’s ${OFFICE_LABELS[term.office]} term`}
                              >
                                <PencilIcon className="size-3.5" />
                                Edit
                              </button>
                              <button
                                type="button"
                                className={SMALL_BUTTON_CLASS}
                                onClick={() => setDialog({ mode: 'remove', term })}
                                aria-label={`Remove ${term.memberName}’s ${OFFICE_LABELS[term.office]} term`}
                              >
                                <CloseIcon className="size-3.5" />
                                Remove
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      {(dialog.mode === 'add' || dialog.mode === 'edit') && (
        <OfficerTermDialog
          term={dialog.mode === 'edit' ? dialog.term : null}
          terms={list}
          members={memberOptions}
          onSave={save}
          onClose={closeDialog}
        />
      )}
      {dialog.mode === 'remove' && (
        <RemoveTermDialog
          term={dialog.term}
          onCancel={closeDialog}
          onConfirm={() => remove(dialog.term)}
        />
      )}
    </section>
  );
}
