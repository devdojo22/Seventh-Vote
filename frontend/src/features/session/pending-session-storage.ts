import type { PendingSession } from '@/stores/session-store';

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

function isPending(value: unknown): value is PendingSession {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.runId === 'string' &&
    typeof p.input === 'object' &&
    p.input !== null &&
    Array.isArray(p.present) &&
    p.present.every((id) => typeof id === 'string') &&
    typeof p.answered === 'number' &&
    Array.isArray(p.failures) &&
    typeof p.message === 'string'
  );
}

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
  return ours && isPending(pending) ? pending : null;
}
