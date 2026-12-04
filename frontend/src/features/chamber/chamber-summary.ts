import type { Member } from '@/types/member';

const SEAT_POSITION = /,\s*position\b.*$/i;
const SUPER_DISTRICT = /^super\b/i;

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

export function districtCounts(members: readonly Member[]): {
  districts: number;
  superDistricts: number;
} {
  const districts = new Set(members.map((m) => m.district.replace(SEAT_POSITION, '').trim()));
  const superDistricts = [...districts].filter((d) => SUPER_DISTRICT.test(d)).length;
  return { districts: districts.size, superDistricts };
}

export function councilTermMeta(seatCount: number, members: readonly Member[]): string {
  const { districts, superDistricts } = districtCounts(members);
  return [
    plural(seatCount, 'seat', 'seats'),
    districts > 0 && plural(districts, 'district', 'districts'),
    superDistricts > 0 && plural(superDistricts, 'super district', 'super districts'),
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface ApprovalSummary {
  total: number;
  approved: number;
  drafts: number;
}

export function approvalSummary(members: readonly Member[]): ApprovalSummary {
  const approved = members.filter((m) => m.basis === 'approved').length;
  return { total: members.length, approved, drafts: members.length - approved };
}

export function approvalDescription({ total, approved, drafts }: ApprovalSummary): string {
  if (drafts === 0) return 'Every member runs on an approved dossier.';
  if (approved === 0) {
    return `All ${plural(total, 'member runs', 'members run')} on their latest saved version until approved.`;
  }
  return `The other ${plural(drafts, 'member runs', 'members run')} on their latest saved version until approved.`;
}

export function draftsLabel(drafts: number): string {
  return plural(drafts, 'draft', 'drafts');
}
