import { alignment, postureLabel, recordDepth, type MayorPosture } from '@/lib/members';
import type { Member } from '@/types/member';

export type MemberSortKey = 'district' | 'name' | 'record';
export type PostureFilter = MayorPosture | 'all';
export type MemberView = 'grid' | 'list';

export const MEMBER_SORTS: { id: MemberSortKey; label: string }[] = [
  { id: 'district', label: 'District' },
  { id: 'name', label: 'Name' },
  { id: 'record', label: 'Record depth' },
];

const byName = (a: Member, b: Member) => a.name.localeCompare(b.name);

export const COMPARE_MEMBERS: Record<MemberSortKey, (a: Member, b: Member) => number> = {
  district: (a, b) => a.district.localeCompare(b.district, 'en', { numeric: true }) || byName(a, b),
  name: byName,
  record: (a, b) => recordDepth(b).percent - recordDepth(a).percent || byName(a, b),
};

const POSTURE_ORDER: readonly MayorPosture[] = ['ally', 'independent', 'critic'];

export interface PostureCount {
  posture: MayorPosture;
  label: string;
  count: number;
}

export function postureCounts(members: readonly Member[]): PostureCount[] {
  const counts = new Map<MayorPosture, number>();
  for (const m of members) {
    const posture = alignment(m);
    counts.set(posture, (counts.get(posture) ?? 0) + 1);
  }
  return POSTURE_ORDER.filter((p) => counts.has(p)).map((posture) => ({
    posture,
    label: postureLabel(posture),
    count: counts.get(posture) ?? 0,
  }));
}

export function matchesQuery(member: Member, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [member.name, member.district, ...Object.keys(member.committees)].some((text) =>
    text.toLowerCase().includes(q),
  );
}

export interface MemberFilters {
  query: string;
  posture: PostureFilter;
  draftsOnly: boolean;
  sort: MemberSortKey;
}

export function filterMembers(members: readonly Member[], filters: MemberFilters): Member[] {
  return members
    .filter(
      (m) =>
        (filters.posture === 'all' || alignment(m) === filters.posture) &&
        (!filters.draftsOnly || m.basis === 'unreviewed') &&
        matchesQuery(m, filters.query),
    )
    .sort(COMPARE_MEMBERS[filters.sort]);
}
