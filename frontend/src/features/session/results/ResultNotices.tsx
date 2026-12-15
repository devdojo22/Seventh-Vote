import type { ComponentType } from 'react';
import { Link } from 'react-router';
import {
  AlertIcon,
  HelpCircleIcon,
  LockIcon,
  MinusIcon,
  PencilIcon,
  SlidersIcon,
  type IconProps,
} from '@/components/ui/icons';
import { useDossierAccess } from '@/features/dossiers/use-dossier-access';
import { attentionCount, type ResultNotice, type ResultNoticeKind } from './result-notices';

const DOSSIERS_PATH = '/dossiers';

const NOTICE_ICONS: Record<ResultNoticeKind, ComponentType<IconProps>> = {
  drafts: PencilIcon,
  evidence: HelpCircleIcon,
  abstentions: MinusIcon,
  oneShot: LockIcon,
  threshold: SlidersIcon,
};

const GRID_COLUMNS: Record<number, string> = {
  1: '',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-2 lg:grid-cols-3',
  4: 'sm:grid-cols-2 lg:grid-cols-4',
};

export function ResultNotices({ notices }: { notices: ResultNotice[] }) {
  const { canView: canReviewDrafts } = useDossierAccess();
  if (notices.length === 0) return null;
  const attention = attentionCount(notices);

  return (
    <section
      aria-labelledby="result-notices-title"
      className="rounded-panel border border-line bg-white px-6 py-5 font-jakarta shadow-panel sm:px-8 sm:py-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line2 pb-4">
        <h3
          id="result-notices-title"
          className="flex items-center gap-2.5 text-[17px] font-bold text-navy"
        >
          <AlertIcon className="size-5 shrink-0 text-amber" />
          Before you rely on this result
        </h3>
        {attention > 0 && (
          <p className="text-[13px] font-medium text-muted">
            <strong className="font-bold text-amber">{attention}</strong>{' '}
            {attention === 1 ? 'needs' : 'need'} your attention
          </p>
        )}
      </div>

      <ul
        className={`grid grid-cols-1 gap-x-8 gap-y-6 pt-5 ${GRID_COLUMNS[notices.length] ?? GRID_COLUMNS[4]}`}
      >
        {notices.map((notice) => {
          const Icon = NOTICE_ICONS[notice.kind];
          return (
            <li key={notice.kind} className="min-w-0">
              <span
                aria-hidden="true"
                className={`mb-3.5 grid size-9 place-items-center rounded-lg ${
                  notice.attention ? 'bg-gold-tint text-amber' : 'bg-steel-bg text-navy/70'
                }`}
              >
                <Icon className="size-4" />
              </span>
              <h4 className="text-sm leading-snug font-bold text-navy">{notice.title}</h4>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{notice.body}</p>
              {notice.kind === 'drafts' && canReviewDrafts && (
                <Link
                  to={DOSSIERS_PATH}
                  className="mt-3 inline-block border-b border-gold pb-0.5 text-[13px] font-bold text-navy transition-colors hover:text-gold focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
                >
                  Review drafts
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
