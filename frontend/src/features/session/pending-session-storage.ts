import { z } from 'zod';
import type { PendingSession } from '@/stores/session-store';
import {
  ASKS,
  ATTENDANCE_STATUSES,
  CATEGORY_IDS,
  DISTRICT_IMPACTS,
  FISCAL_IMPACTS,
  MEMBER_FAILURE_CODES,
  PRIORITIES,
} from '@/types/simulation';

const KEY = 'seventh-vote.pending-session';

export interface PendingOwner {
  userId: string;
  workspaceId: string;
}

interface StoredPending extends PendingOwner {
  pending: PendingSession;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingSession(owner: PendingOwner | null, pending: PendingSession): void {
  if (!owner) return;
  const stored: StoredPending = { ...owner, pending };
  try {
    storage()?.setItem(KEY, JSON.stringify(stored));
  } catch {
    // storage full or blocked: kept in memory only
  }
}

export function forgetPendingSession(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    // storage blocked: nothing was kept
  }
}

const keptFailureSchema = z.object({
  memberId: z.string(),
  memberName: z.string(),
  memberSlug: z.string(),
  versionNo: z.number(),
  code: z.enum(MEMBER_FAILURE_CODES),
  error: z.string(),
});

const keptInputSchema = z.object({
  title: z.string(),
  desc: z.string(),
  category: z.enum(CATEGORY_IDS),
  actionType: z.string(),
  committee: z.string(),
  committeeChair: z.string(),
  fiscal: z.enum(FISCAL_IMPACTS),
  ask: z.enum(ASKS),
  impact: z.enum(DISTRICT_IMPACTS),
  priority: z.enum(PRIORITIES),
  districts: z.array(z.string()),
  attendance: z.record(z.string(), z.enum(ATTENDANCE_STATUSES)),
});

const keptPendingSchema = z.object({
  runId: z.string(),
  input: keptInputSchema,
  present: z.array(z.string()),
  answered: z.number(),
  failures: z.array(keptFailureSchema),
  message: z.string(),
}) satisfies z.ZodType<PendingSession>;

export function loadPendingSession(owner: PendingOwner | null): PendingSession | null {
  if (!owner) return null;
  let stored: unknown;
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return null;
    stored = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof stored !== 'object' || stored === null) return null;
  const { userId, workspaceId, pending } = stored as Partial<StoredPending>;
  const ours = userId === owner.userId && workspaceId === owner.workspaceId;
  if (!ours) return null;
  const parsed = keptPendingSchema.safeParse(pending);
  if (!parsed.success) {
    forgetPendingSession();
    return null;
  }
  return parsed.data;
}
