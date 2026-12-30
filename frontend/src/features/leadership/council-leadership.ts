import { formatCalendarDate } from '@/lib/date-format';
import type { CouncilOfficer } from '@/types/council';


export const OFFICES = ['chair', 'viceChair', 'chairEmeritus'] as const;
export type Office = (typeof OFFICES)[number];

export const OFFICE_LABELS: Record<Office, string> = {
  chair: 'Chair',
  viceChair: 'Vice Chair',
  chairEmeritus: 'Chair Emeritus',
};

export interface OfficerTerm {
  id: string;
  office: Office;
  memberId: string;
  memberName: string;
  memberArchived: boolean;
  title: string;
  start: string | null;
  end: string | null;
  sourceLabel: string;
  sourceUrl: string;
}

export type TermStatus = 'current' | 'scheduled' | 'ended';

export const TERM_STATUS_LABELS: Record<TermStatus, string> = {
  current: 'Current',
  scheduled: 'Scheduled',
  ended: 'Ended',
};

export function todayIso(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function covers(term: OfficerTerm, date: string): boolean {
  return (term.start === null || term.start <= date) && (term.end === null || date <= term.end);
}

export function termStatus(term: OfficerTerm, date: string): TermStatus {
  if (term.start !== null && date < term.start) return 'scheduled';
  if (term.end !== null && date > term.end) return 'ended';
  return 'current';
}

function holds(term: OfficerTerm, office: Office, date: string): boolean {
  return term.office === office && !term.memberArchived && covers(term, date);
}

export function officersOn(terms: readonly OfficerTerm[], date: string): CouncilOfficer[] {
  return OFFICES.filter((office) => terms.some((t) => t.office === office)).map((office) => {
    const holder = terms.find((t) => holds(t, office, date));
    return holder
      ? { title: holder.title, name: holder.memberName }
      : { title: OFFICE_LABELS[office], name: 'Not set' };
  });
}

export function nextChangeDate(terms: readonly OfficerTerm[], date: string): string | null {
  const starts = terms
    .map((t) => t.start)
    .filter((start): start is string => start !== null && start > date)
    .sort();
  return starts[0] ?? null;
}

export function vacantOffices(terms: readonly OfficerTerm[], date: string): Office[] {
  return OFFICES.filter(
    (office) =>
      terms.some((t) => t.office === office) && !terms.some((t) => holds(t, office, date)),
  );
}

export function officesHeldBy(
  terms: readonly OfficerTerm[],
  memberId: string,
  date: string,
): string[] {
  return sortTerms(terms)
    .filter((t) => t.memberId === memberId && termStatus(t, date) !== 'ended')
    .map((t) => t.title)
    .filter((title, index, all) => all.indexOf(title) === index);
}

function rangesOverlap(a: OfficerTerm, b: OfficerTerm): boolean {
  const aStart = a.start ?? '0000-01-01';
  const bStart = b.start ?? '0000-01-01';
  const aEnd = a.end ?? '9999-12-31';
  const bEnd = b.end ?? '9999-12-31';
  return aStart <= bEnd && bStart <= aEnd;
}

export function overlappingTerm(
  terms: readonly OfficerTerm[],
  candidate: OfficerTerm,
): OfficerTerm | undefined {
  return terms.find(
    (t) => t.id !== candidate.id && t.office === candidate.office && rangesOverlap(t, candidate),
  );
}

export function sortTerms(terms: readonly OfficerTerm[]): OfficerTerm[] {
  return [...terms].sort(
    (a, b) =>
      OFFICES.indexOf(a.office) - OFFICES.indexOf(b.office) ||
      (b.start ?? '').localeCompare(a.start ?? ''),
  );
}

export function formatTerm(term: OfficerTerm): string {
  const start = term.start ? formatCalendarDate(term.start) : 'Start not recorded';
  const end = term.end ? formatCalendarDate(term.end) : 'no end date';
  return `${start} – ${end}`;
}

export function canShowOfficersFor(
  pageWorkspaceId: string,
  activeWorkspaceId: string | null,
): boolean {
  return activeWorkspaceId !== null && pageWorkspaceId === activeWorkspaceId;
}
