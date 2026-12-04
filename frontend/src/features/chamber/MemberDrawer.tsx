import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { BulletList } from '@/components/ui/BulletList';
import { Callout } from '@/components/ui/Callout';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  AlertIcon,
  ArrowUpRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  LockIcon,
} from '@/components/ui/icons';
import { Meter } from '@/components/ui/Meter';
import { dossierHref } from '@/features/dossiers/dossier-api';
import { useDossierAccess } from '@/features/dossiers/use-dossier-access';
import {
  alignment,
  fieldText,
  initials,
  POSTURE_CLASSES,
  postureLabel,
  recordDepth,
  sinceYear,
} from '@/lib/members';
import { isHttpUrl } from '@/lib/url';
import { useAppStore } from '@/stores/app-store';
import { useCouncilStore } from '@/stores/council-store';
import type { Member } from '@/types/member';
import { IssuePositions } from './IssuePositions';
import { KeyRecordTimeline } from './KeyRecordTimeline';
import { YourCallControl } from './YourCallControl';

type DrawerTab = 'overview' | 'positions' | 'record' | 'style';

const DRAWER_TABS: { id: DrawerTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'positions', label: 'Positions' },
  { id: 'record', label: 'Record' },
  { id: 'style', label: 'Style' },
];

const SECTION_CARD_CLASS =
  'divide-y divide-line2 rounded-2xl border border-line bg-white shadow-card *:p-5 sm:*:p-6';

const HEADER_BUTTON_CLASS =
  'grid size-10 shrink-0 cursor-pointer place-items-center rounded-full border border-white/25 text-white/85 transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none';

const PILL_CLASS =
  'inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[13px] leading-none font-semibold whitespace-nowrap';

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 font-display text-lg font-bold text-navy">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}

function Dot() {
  return <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />;
}

function MemberStatusPills({ member }: { member: Member }) {
  const depth = recordDepth(member);
  const posture = alignment(member);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={`${PILL_CLASS} ${POSTURE_CLASSES[posture]}`}>
        <Dot />
        {postureLabel(posture)} posture
      </span>
      <span className={`${PILL_CLASS} border border-line bg-white text-navy`}>
        {depth.label} record
        <Meter
          percent={depth.percent}
          label={`${depth.label} record, ${String(depth.percent)} out of 100`}
          className="w-11"
        />
        <span className="text-muted tabular-nums">{depth.percent}/100</span>
      </span>
      {member.basis === 'unreviewed' && (
        <span className={`${PILL_CLASS} bg-draft-tint text-amber`}>
          <span aria-hidden="true" className="size-1.5 rounded-full bg-gold" />
          Unreviewed draft
        </span>
      )}
    </div>
  );
}

export function MemberDrawer() {
  const memberId = useAppStore((s) => s.openMemberId);
  const closeMember = useAppStore((s) => s.closeMember);
  const member = useCouncilStore((s) => (memberId ? s.membersById[memberId] : undefined));
  const { canView: canViewDossier } = useDossierAccess();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [tabState, setTabState] = useState<{ memberId: string | null; tab: DrawerTab }>({
    memberId,
    tab: 'overview',
  });
  // Each member opens on Overview.
  const tab = tabState.memberId === memberId ? tabState.tab : 'overview';
  const selectTab = (next: DrawerTab) => setTabState({ memberId, tab: next });

  useEffect(() => {
    if (!member) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMember();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [member, closeMember]);

  if (!member) return null;

  const quotes = member.notable_quotes.filter((q) => isHttpUrl(q.source_url));

  return (
    <div
      className="fixed inset-0 z-50 flex animate-fade-in justify-end bg-navy/50 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-name"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeMember();
      }}
    >
      <div className="flex h-full w-full max-w-[720px] animate-slide-in-right flex-col overflow-y-auto bg-paper shadow-elevated sm:mr-3 sm:rounded-r-panel">
        <div className="sticky top-0 z-20 shrink-0 bg-linear-90 from-navy to-forest font-jakarta text-white">
          <div className="flex items-start gap-4 p-5 sm:px-7 sm:py-6">
            <span
              aria-hidden="true"
              className="grid size-16 shrink-0 place-items-center rounded-full bg-white text-lg font-bold text-navy ring-3 ring-gold"
            >
              {initials(member.name)}
            </span>
            <div className="min-w-0 flex-1 self-center">
              <h2
                id="drawer-name"
                className="truncate text-2xl leading-tight font-extrabold tracking-[-0.02em] sm:text-[26px]"
              >
                {member.name}
              </h2>
              <p className="mt-1 flex items-center gap-2 truncate text-sm text-white/65">
                {member.district}
                <span aria-hidden="true" className="size-1 rounded-full bg-white/45" />
                Since {sinceYear(member.took_office)}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {canViewDossier && (
                <Link
                  to={dossierHref({ id: member.uuid, member: { slug: member.id } })}
                  onClick={closeMember}
                  className={HEADER_BUTTON_CLASS}
                  aria-label="Open full dossier"
                  title="Open full dossier"
                >
                  <ExternalLinkIcon className="size-4" />
                </Link>
              )}
              <button
                ref={closeRef}
                type="button"
                className={HEADER_BUTTON_CLASS}
                aria-label="Close dossier"
                onClick={closeMember}
              >
                <CloseIcon className="size-4.5" />
              </button>
            </div>
          </div>
        </div>

        <div className="shrink-0 space-y-4 border-b border-line bg-white px-5 pt-4 font-jakarta sm:px-7">
          <MemberStatusPills member={member} />
          <div
            role="tablist"
            aria-label="Dossier sections"
            className="flex gap-7 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {DRAWER_TABS.map((t) => {
              const selected = t.id === tab;
              return (
                <button
                  key={t.id}
                  id={`drawer-tab-${t.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls="drawer-tabpanel"
                  onClick={() => selectTab(t.id)}
                  className={`shrink-0 cursor-pointer border-b-2 pt-1 pb-3 text-[15px] whitespace-nowrap transition-colors focus-visible:text-navy focus-visible:outline-none ${
                    selected
                      ? 'border-gold font-semibold text-navy'
                      : 'border-transparent font-medium text-muted hover:text-navy'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        <div
          id="drawer-tabpanel"
          role="tabpanel"
          aria-labelledby={`drawer-tab-${tab}`}
          className="flex-1 space-y-4 p-4 pb-16 text-[13px] leading-relaxed text-ink/80 sm:p-6"
        >
          {member.basis === 'unreviewed' && (
            <div className="flex gap-3 rounded-xl bg-draft-tint/80 px-4 py-3.5 font-jakarta text-[13px] leading-relaxed text-amber">
              <AlertIcon className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0">
                <strong className="block font-bold">This dossier is an unreviewed draft.</strong>
                The simulation uses the latest saved version until one is approved.
              </div>
            </div>
          )}

          {tab === 'overview' && (
            <>
              <div className="space-y-6 rounded-2xl border border-line bg-white p-5 shadow-card sm:p-6">
                <Section
                  title="Your call · private"
                  icon={<LockIcon className="size-4 text-gold" />}
                >
                  <YourCallControl member={member} />
                </Section>
              </div>

              <div className={SECTION_CARD_CLASS}>
                <Section title="Profile">
                  <p>{member.bio}</p>
                  <p>
                    <strong className="font-semibold text-navy">Political style:</strong>{' '}
                    {fieldText(member.political_style)}
                  </p>
                </Section>

                <Section title="Committees & leadership">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {Object.entries(member.committees).map(([committee, role]) => (
                      <div className="rounded-xl bg-paper px-3.5 py-3 text-xs" key={committee}>
                        <strong className="mb-0.5 block font-semibold text-navy">
                          {committee}
                        </strong>
                        <span className="text-muted">{role}</span>
                      </div>
                    ))}
                  </div>
                </Section>
              </div>
            </>
          )}

          {tab === 'positions' && <IssuePositions key={member.id} member={member} />}

          {tab === 'record' && <KeyRecordTimeline records={member.key_votes} />}

          {tab === 'record' && (
            <div className={SECTION_CARD_CLASS}>
              <Section title="Data gaps">
                {member.data_gaps.length > 0 ? (
                  <Callout>
                    <BulletList items={member.data_gaps} />
                  </Callout>
                ) : (
                  <EmptyState>
                    No data gaps recorded. This member's dossier has no known missing information.
                  </EmptyState>
                )}
              </Section>
            </div>
          )}

          {tab === 'style' && (
            <div className={SECTION_CARD_CLASS}>
              <Section title="Thinking Evidence">
                <p className="text-[14.5px] leading-[1.75] text-ink/80">
                  {fieldText(member.twin_voice)}
                </p>
                {quotes.length > 0 ? (
                  <div className="space-y-3">
                    {quotes.map((q) => (
                      <figure
                        className="rounded-2xl bg-navy px-6 py-5 font-jakarta text-white shadow-card"
                        key={q.id}
                      >
                        <span
                          aria-hidden="true"
                          className="block font-display text-3xl leading-none font-bold text-gold"
                        >
                          &ldquo;
                        </span>
                        <blockquote className="mt-1 text-lg leading-snug font-bold sm:text-[19px]">
                          {q.quote}
                        </blockquote>
                        <figcaption className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/65">
                          {q.context && <span>{q.context}</span>}
                          <a
                            href={q.source_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={q.source_name}
                            className="inline-flex items-center gap-1 font-semibold text-gold2 underline decoration-gold2/40 underline-offset-[3px] transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
                          >
                            Source
                            <ArrowUpRightIcon className="size-3" />
                          </a>
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                ) : (
                  <EmptyState>No verified direct quote available.</EmptyState>
                )}
              </Section>

              <Section title="Decision pattern">
                <p>
                  <strong className="font-semibold text-navy">Voting bloc:</strong>{' '}
                  {member.voting_bloc}
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-2 rounded-xl bg-brick-bg/60 p-4">
                    <strong className="block text-xs font-bold tracking-wide text-brick uppercase">
                      Opposition triggers
                    </strong>
                    <BulletList items={member.opposition_triggers} />
                  </div>
                  <div className="space-y-2 rounded-xl bg-pine-bg/70 p-4">
                    <strong className="block text-xs font-bold tracking-wide text-pine uppercase">
                      Persuasion levers
                    </strong>
                    <BulletList items={member.persuasion_levers} />
                  </div>
                </div>
              </Section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
