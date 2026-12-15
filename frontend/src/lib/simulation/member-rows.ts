import type { Member, MemberId } from '@/types/member';
import type { AttendanceStatus } from '@/types/simulation';

export function participationOf(
  memberId: MemberId,
  attendance: Readonly<Record<MemberId, AttendanceStatus>>,
): AttendanceStatus {
  return attendance[memberId] ?? 'present';
}

export function presentMemberIds(
  members: readonly Member[],
  attendance: Readonly<Record<MemberId, AttendanceStatus>>,
): MemberId[] {
  return members.filter((m) => participationOf(m.id, attendance) === 'present').map((m) => m.id);
}
