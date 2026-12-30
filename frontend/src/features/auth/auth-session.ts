import { forgetPendingSession } from '@/features/session/pending-session-storage';
import { ApiError } from '@/lib/api/http';
import { useAuthSessionStore } from '@/stores/auth-session-store';
import { useCouncilStore } from '@/stores/council-store';
import { useInvitationStore } from '@/stores/invitation-store';
import { usePrepStore } from '@/stores/prep-store';
import { useSessionStore } from '@/stores/session-store';
import { useVerificationChallengeStore } from '@/stores/verification-challenge-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import {
  changePassword,
  fetchCurrentUser,
  logoutSession,
  refreshSession,
  switchWorkspace,
  type ChangePasswordRequest,
  type SessionResponse,
} from './auth-api';
import { broadcastAuth, listenForAuthBroadcasts, type AuthBroadcast } from './auth-broadcast';
import { isSignOutPending, setSignOutPending } from './sign-out-marker';

class SignedOutError extends Error {
  override readonly name = 'SignedOutError';
}

class SessionChangedError extends Error {
  override readonly name = 'SessionChangedError';
}

export class SignOutIncompleteError extends Error {
  override readonly name = 'SignOutIncompleteError';
}

export function isSessionRejected(error: unknown): boolean {
  return (
    error instanceof SignedOutError ||
    error instanceof SessionChangedError ||
    (error instanceof ApiError && error.status === 401)
  );
}

class StaleSessionError extends Error {
  override readonly name = 'StaleSessionError';
}

const currentEpoch = () => useAuthSessionStore.getState().epoch;

let dataOwnerId: string | null = null;

function clearUserData({ keepInvitation }: { keepInvitation: boolean }): void {
  useWorkspaceStore.getState().clearCalls();
  useSessionStore.getState().reset();
  forgetPendingSession(); 
  useCouncilStore.getState().clear();
  usePrepStore.getState().reset();
  if (!keepInvitation) useInvitationStore.getState().clearToken();
  dataOwnerId = null;
}

function expireSession(): void {
  const signedIn = useAuthSessionStore.getState().user !== null;
  useAuthSessionStore.getState().expire();
  clearUserData({ keepInvitation: !signedIn });
}

export function startSession(session: SessionResponse): void {
  const previousUser = useAuthSessionStore.getState().user !== null || dataOwnerId !== null;
  clearUserData({ keepInvitation: !previousUser });
  setSignOutPending(false);
  useAuthSessionStore.getState().setSession(session);
  broadcastAuth('signed-in');
}

function tokenSubject(accessToken: string): string | null {
  const payload = accessToken.split('.')[1];
  if (payload === undefined) return null;
  try {
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof claims !== 'object' || claims === null) return null;
    const { sub } = claims as { sub?: unknown };
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

const REFRESH_COOKIE_LOCK = 'seventh-vote:refresh-cookie';

function withRefreshCookie<T>(request: () => Promise<T>): Promise<T> {
  if (!('locks' in navigator)) return request();
  return navigator.locks.request(REFRESH_COOKIE_LOCK, request);
}

let refreshing: { epoch: number; promise: Promise<string> } | null = null;

function refreshAccessToken({ fresh = false } = {}): Promise<string> {
  const epoch = currentEpoch();
  if (!fresh && refreshing?.epoch === epoch) return refreshing.promise;
  const previous = refreshing?.promise;
  const promise = (async () => {
    if (previous) await previous.catch(() => undefined);
    if (isSignOutPending()) {
      await endServerSession();
      throw new SignedOutError('Signed out on this device');
    }
    const session = await withRefreshCookie(() => refreshSession());
    if (currentEpoch() !== epoch) throw new StaleSessionError('Session changed during refresh');
    const loaded = useAuthSessionStore.getState().user;
    if (loaded !== null && tokenSubject(session.accessToken) !== loaded.id) {
      throw new SessionChangedError('The session now belongs to another user');
    }
    const workspaceChanged = useAuthSessionStore.getState().workspaceId !== session.workspaceId;
    useAuthSessionStore.getState().rotateSession(session);
    if (loaded !== null && workspaceChanged) {
      useWorkspaceStore.getState().clearCalls();
      void reloadCurrentUser().catch(() => undefined);
    }
    return session.accessToken;
  })().finally(() => {
    if (refreshing?.promise === promise) refreshing = null;
  });
  refreshing = { epoch, promise };
  return promise;
}


export async function withAccessToken<T>(request: (accessToken: string) => Promise<T>): Promise<T> {
  const epoch = currentEpoch();
  const current = useAuthSessionStore.getState().accessToken;
  try {
    if (current !== null) {
      try {
        return await request(current);
      } catch (error) {
        if (!isSessionRejected(error)) throw error;
      }
    }
    return await request(await refreshAccessToken());
  } catch (error) {
    if (isSessionRejected(error) && currentEpoch() === epoch) expireSession();
    throw error;
  }
}

let restoring: { epoch: number; promise: Promise<void> } | null = null;


export function restoreSession(): Promise<void> {
  const epoch = currentEpoch();
  if (restoring?.epoch === epoch) return restoring.promise;
  const promise = (async () => {
    const store = useAuthSessionStore.getState();
    store.setStatus('loading');
    try {
      const user = await withAccessToken((token) => fetchCurrentUser(token));
      if (currentEpoch() !== epoch) return;
      if (dataOwnerId !== null && dataOwnerId !== user.id) clearUserData({ keepInvitation: false });
      dataOwnerId = user.id;
      store.setUser(user);
    } catch (error) {
      if (currentEpoch() !== epoch) return;
      if (isSessionRejected(error)) expireSession();
      else store.setStatus('error');
    }
  })().finally(() => {
    if (restoring?.promise === promise) restoring = null;
  });
  restoring = { epoch, promise };
  return promise;
}

export async function reloadCurrentUser(): Promise<void> {
  const epoch = currentEpoch();
  const user = await withAccessToken((token) => fetchCurrentUser(token));
  if (currentEpoch() === epoch) useAuthSessionStore.getState().setUser(user);
}

export async function changeWorkspace(workspaceId: string): Promise<void> {
  const epoch = currentEpoch();
  const session = await withAccessToken((token) =>
    withRefreshCookie(() => switchWorkspace(token, workspaceId)),
  );
  if (currentEpoch() !== epoch) return;
  useAuthSessionStore.getState().rotateSession(session);
  broadcastAuth('workspace-changed');
  useWorkspaceStore.getState().clearCalls();
  await reloadCurrentUser();
}

export async function changeOwnPassword(request: ChangePasswordRequest): Promise<boolean> {
  useAuthSessionStore.getState().advanceEpoch();
  const epoch = currentEpoch();
  const session = await withAccessToken((token) =>
    withRefreshCookie(() => changePassword(token, request)),
  );
  if (currentEpoch() !== epoch) return false;
  useAuthSessionStore.getState().rotateSession(session);
  return true;
}

async function endServerSession(): Promise<boolean> {
  try {
    await withRefreshCookie(() => logoutSession());
    setSignOutPending(false);
    return true;
  } catch {
    return false;
  }
}

export async function signOut(): Promise<void> {
  setSignOutPending(true);
  useAuthSessionStore.getState().clear();
  useVerificationChallengeStore.getState().clearChallenge();
  clearUserData({ keepInvitation: false });
  broadcastAuth('signed-out');
  if (!(await endServerSession()) && !(await endServerSession())) {
    throw new SignOutIncompleteError('The server did not confirm the sign-out');
  }
}

function onOtherTab(message: AuthBroadcast): void {
  const { accessToken, user, status } = useAuthSessionStore.getState();
  if (accessToken === null && user === null && status !== 'loading') return;
  if (message === 'signed-out') {
    useAuthSessionStore.getState().clear();
    useVerificationChallengeStore.getState().clearChallenge();
    clearUserData({ keepInvitation: false });
  } else if (user === null) {
    useAuthSessionStore.getState().invalidate();
  } else {
    void followSessionElsewhere(user.id);
  }
}

async function followSessionElsewhere(userId: string): Promise<void> {
  const epoch = currentEpoch();
  const previousWorkspace = useAuthSessionStore.getState().workspaceId;
  try {
    await refreshAccessToken({ fresh: true });
  } catch (error) {
    if (isSessionRejected(error) && currentEpoch() === epoch) useAuthSessionStore.getState().invalidate();
    return;
  }
  const { workspaceId, user } = useAuthSessionStore.getState();
  if (currentEpoch() !== epoch || user?.id !== userId) return;
  if (workspaceId !== previousWorkspace) return; // the refresh already reloaded the user
  await reloadCurrentUser().catch(() => undefined);
}

export function followOtherTabs(): void {
  listenForAuthBroadcasts(onOtherTab);
}
