import { STANCES } from '@/data/stances';
import type { Member, MemberId } from '@/types/member';
import type { AttendanceStatus, StanceLabel, StanceScore } from '@/types/simulation';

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

export function stanceScore(stance: StanceLabel): StanceScore {
  const definition = STANCES.find((s) => s.label === stance);
  if (!definition) throw new Error(`Unknown stance: ${stance}`);
  return definition.score;
}
