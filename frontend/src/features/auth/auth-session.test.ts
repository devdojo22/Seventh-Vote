import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/http';
import { useAuthSessionStore } from '@/stores/auth-session-store';
import { useVerificationChallengeStore } from '@/stores/verification-challenge-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { CurrentUser, SessionResponse } from './auth-api';
import { logoutSession, refreshSession, fetchCurrentUser, switchWorkspace } from './auth-api';
import {
  changeWorkspace,
  followOtherTabs,
  isSessionRejected,
  restoreSession,
  signOut,
  SignOutIncompleteError,
  startSession,
  withAccessToken,
} from './auth-session';
import { isSignOutPending } from './sign-out-marker';

vi.mock('./auth-api', () => ({
  logoutSession: vi.fn(),
  refreshSession: vi.fn(),
  fetchCurrentUser: vi.fn(),
  switchWorkspace: vi.fn(),
  changePassword: vi.fn(),
}));

const SESSION: SessionResponse = { accessToken: 'access-1', workspaceId: null, role: null };
const USER = { id: 'user-1' } as CurrentUser;

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => items.delete(key),
    setItem: (key, value) => items.set(key, value),
  };
}

const networkDown = () => Promise.reject(new TypeError('Failed to fetch'));

type Listener = (event: { data: unknown }) => void;

class FakeChannel {
  static open: FakeChannel[] = [];
  readonly name: string;
  private readonly listeners: Listener[] = [];

  constructor(name: string) {
    this.name = name;
    FakeChannel.open.push(this);
  }

  addEventListener(_type: 'message', listener: Listener): void {
    this.listeners.push(listener);
  }

  postMessage(data: unknown): void {
    for (const other of FakeChannel.open) {
      if (other !== this && other.name === this.name) other.listeners.forEach((l) => l({ data }));
    }
  }

  close(): void {
    FakeChannel.open = FakeChannel.open.filter((c) => c !== this);
  }
}

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', FakeChannel);
});

describe('signing out', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { localStorage: memoryStorage() });
    vi.mocked(fetchCurrentUser).mockResolvedValue(USER);
    vi.mocked(refreshSession).mockResolvedValue(SESSION);
    startSession(SESSION);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('ends the server session and leaves nothing pending when the server answers', async () => {
    vi.mocked(logoutSession).mockResolvedValue(undefined);
    await signOut();
    expect(logoutSession).toHaveBeenCalledTimes(1);
    expect(isSignOutPending()).toBe(false);
    expect(useAuthSessionStore.getState().accessToken).toBeNull();
  });

  it('retries once, then reports that the server was not reached and keeps the sign-out pending', async () => {
    vi.mocked(logoutSession).mockImplementation(networkDown);
    await expect(signOut()).rejects.toBeInstanceOf(SignOutIncompleteError);
    expect(logoutSession).toHaveBeenCalledTimes(2);
    expect(isSignOutPending()).toBe(true);
    expect(useAuthSessionStore.getState().accessToken).toBeNull();
  });

  it('a later visit finishes the sign-out instead of signing back in with the cookie', async () => {
    vi.mocked(logoutSession).mockImplementation(networkDown);
    await signOut().catch(() => undefined);

    vi.mocked(logoutSession).mockReset().mockResolvedValue(undefined);
    await restoreSession();
    expect(refreshSession).not.toHaveBeenCalled();
    expect(logoutSession).toHaveBeenCalledTimes(1);
    expect(isSignOutPending()).toBe(false);
    expect(useAuthSessionStore.getState().status).toBe('anonymous');
    expect(useAuthSessionStore.getState().user).toBeNull();
  });

  it('stays signed out while the server still can not be reached', async () => {
    vi.mocked(logoutSession).mockImplementation(networkDown);
    await signOut().catch(() => undefined);
    await restoreSession();
    await restoreSession();
    expect(refreshSession).not.toHaveBeenCalled();
    expect(isSignOutPending()).toBe(true);
    expect(useAuthSessionStore.getState().status).toBe('anonymous');
  });

  it('a new sign-in clears the pending sign-out, and the session restores normally again', async () => {
    vi.mocked(logoutSession).mockImplementation(networkDown);
    await signOut().catch(() => undefined);

    startSession(SESSION);
    expect(isSignOutPending()).toBe(false);
    useAuthSessionStore.setState({ accessToken: null, status: 'unknown' });
    await restoreSession();
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(useAuthSessionStore.getState().user).toEqual(USER);
  });

  it('without a pending sign-out, a rejected cookie still just ends the session', async () => {
    useAuthSessionStore.setState({ accessToken: null, status: 'unknown' });
    vi.mocked(refreshSession).mockRejectedValue(new ApiError(401, 'Session expired'));
    await restoreSession();
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(logoutSession).not.toHaveBeenCalled();
    expect(useAuthSessionStore.getState().status).toBe('anonymous');
  });
});

function accessToken(sub: string, issue = 1): string {
  const payload = btoa(JSON.stringify({ sub, typ: 'access', issue }))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `header.${payload}.signature`;
}

const USER_2 = { id: 'user-2' } as CurrentUser;
const sessionFor = (sub: string, issue = 1): SessionResponse => ({
  ...SESSION,
  accessToken: accessToken(sub, issue),
});
const tokenRejected = () => new ApiError(401, 'Invalid or expired token');

describe('other tabs', () => {
  let otherTab: FakeChannel;

  beforeEach(async () => {
    vi.stubGlobal('window', { localStorage: memoryStorage() });
    followOtherTabs();
    vi.mocked(fetchCurrentUser).mockResolvedValue(USER);
    startSession(sessionFor('user-1'));
    await restoreSession();
    vi.mocked(fetchCurrentUser).mockClear();
    useWorkspaceStore.getState().setCall('member-1', 'Lean Support');
    otherTab = new FakeChannel('seventh-vote:auth');
  });

  afterEach(() => {
    otherTab.close();
    useWorkspaceStore.getState().clearCalls();
    useVerificationChallengeStore.getState().clearChallenge();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('signing out and signing in here tell the other tabs', async () => {
    const heard: unknown[] = [];
    otherTab.addEventListener('message', (event) => heard.push(event.data));
    vi.mocked(logoutSession).mockResolvedValue(undefined);

    await signOut();
    startSession(sessionFor('user-1'));

    expect(heard).toEqual(['signed-out', 'signed-in']);
  });

  it('a sign-out in another tab clears this tab only: no logout request, no pending marker', () => {
    useVerificationChallengeStore
      .getState()
      .setChallenge({ mfaToken: 'mfa-1', email: 'user@example.com', resendAfterSeconds: 30 });
    const epoch = useAuthSessionStore.getState().epoch;

    otherTab.postMessage('signed-out');

    const state = useAuthSessionStore.getState();
    expect(state).toMatchObject({
      status: 'anonymous',
      accessToken: null,
      user: null,
      sessionExpired: false,
    });
    expect(state.epoch).toBeGreaterThan(epoch);
    expect(useWorkspaceStore.getState().calls).toEqual({});
    expect(useVerificationChallengeStore.getState().challenge).toBeNull();
    expect(logoutSession).not.toHaveBeenCalled();
    expect(refreshSession).not.toHaveBeenCalled();
    expect(isSignOutPending()).toBe(false);
  });

  it('a refresh still in flight when another tab signs out can not bring the session back', async () => {
    let finishRefresh: ((session: SessionResponse) => void) | undefined;
    vi.mocked(refreshSession).mockReturnValue(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );
    const request = vi.fn<(token: string) => Promise<string>>().mockRejectedValue(tokenRejected());
    const call = withAccessToken(request);
    await vi.waitFor(() => expect(refreshSession).toHaveBeenCalled());

    otherTab.postMessage('signed-out');
    finishRefresh?.(sessionFor('user-1', 2));

    await expect(call).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    expect(useAuthSessionStore.getState()).toMatchObject({
      status: 'anonymous',
      accessToken: null,
      user: null,
    });
  });

  it('a sign-in in another tab by someone else makes this tab restore, dropping its data', async () => {
    vi.mocked(refreshSession).mockResolvedValue(sessionFor('user-2'));
    otherTab.postMessage('signed-in');

    await vi.waitFor(() => expect(useAuthSessionStore.getState().status).toBe('unknown'));
    expect(useAuthSessionStore.getState()).toMatchObject({ accessToken: null, user: null });

    vi.mocked(fetchCurrentUser).mockResolvedValue(USER_2);
    await restoreSession();

    expect(useAuthSessionStore.getState()).toMatchObject({
      status: 'authenticated',
      accessToken: accessToken('user-2'),
      user: USER_2,
    });
    expect(useWorkspaceStore.getState().calls).toEqual({});
  });

  it('the same user signing in again in another tab keeps this tab’s page and data', async () => {
    const statuses: string[] = [];
    const unsubscribe = useAuthSessionStore.subscribe((s) => statuses.push(s.status));
    vi.mocked(refreshSession).mockResolvedValue(sessionFor('user-1', 2));
    vi.mocked(fetchCurrentUser).mockResolvedValue(USER);

    otherTab.postMessage('signed-in');
    await vi.waitFor(() => expect(fetchCurrentUser).toHaveBeenCalled());
    unsubscribe();

    expect(statuses.every((status) => status === 'authenticated')).toBe(true);
    expect(useAuthSessionStore.getState()).toMatchObject({
      status: 'authenticated',
      accessToken: accessToken('user-1', 2),
      user: USER,
    });
    expect(useWorkspaceStore.getState().calls).toEqual({ 'member-1': 'Lean Support' });
  });

  it('switching workspace here tells the other tabs', async () => {
    const heard: unknown[] = [];
    otherTab.addEventListener('message', (event) => heard.push(event.data));
    vi.mocked(switchWorkspace).mockResolvedValue({
      ...sessionFor('user-1', 2),
      workspaceId: 'workspace-b',
    });

    await changeWorkspace('workspace-b');

    expect(heard).toEqual(['workspace-changed']);
  });

  it('follows a workspace switch made in another tab at once', async () => {
    const inWorkspaceB = { ...USER, activeWorkspaceId: 'workspace-b' } as CurrentUser;
    vi.mocked(refreshSession).mockResolvedValue({
      ...sessionFor('user-1', 2),
      workspaceId: 'workspace-b',
    });
    vi.mocked(fetchCurrentUser).mockResolvedValue(inWorkspaceB);

    otherTab.postMessage('workspace-changed');
    await vi.waitFor(() => expect(useAuthSessionStore.getState().user).toEqual(inWorkspaceB));

    expect(useAuthSessionStore.getState()).toMatchObject({
      status: 'authenticated',
      workspaceId: 'workspace-b',
    });
    expect(useWorkspaceStore.getState().calls).toEqual({});
    expect(fetchCurrentUser).toHaveBeenCalledTimes(1);
  });

  it('a tab that missed the message reloads its user when a refresh brings another workspace', async () => {
    const inWorkspaceB = { ...USER, activeWorkspaceId: 'workspace-b' } as CurrentUser;
    vi.mocked(refreshSession).mockResolvedValue({
      ...sessionFor('user-1', 2),
      workspaceId: 'workspace-b',
    });
    vi.mocked(fetchCurrentUser).mockResolvedValue(inWorkspaceB);
    const request = vi
      .fn<(token: string) => Promise<string>>()
      .mockRejectedValueOnce(tokenRejected())
      .mockResolvedValue('data');

    await expect(withAccessToken(request)).resolves.toBe('data');
    await vi.waitFor(() => expect(useAuthSessionStore.getState().user).toEqual(inWorkspaceB));
  });

  it('a refresh in flight when another tab signs in does not decide who the cookie belongs to', async () => {
    let finishOld: ((session: SessionResponse) => void) | undefined;
    vi.mocked(refreshSession)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOld = resolve;
        }),
      )
      .mockResolvedValue(sessionFor('user-2'));
    const request = vi.fn<(token: string) => Promise<string>>().mockRejectedValueOnce(tokenRejected());
    const call = withAccessToken(request);
    await vi.waitFor(() => expect(refreshSession).toHaveBeenCalledTimes(1));

    otherTab.postMessage('signed-in');
    finishOld?.(sessionFor('user-1', 2));
    await call.catch(() => undefined);

    await vi.waitFor(() => expect(useAuthSessionStore.getState().status).toBe('unknown'));
    expect(refreshSession).toHaveBeenCalledTimes(2);
    expect(useAuthSessionStore.getState().user).toBeNull();
  });

  it('a sign-in in another tab that this tab can not check yet keeps the page', async () => {
    vi.mocked(refreshSession).mockImplementation(networkDown);

    otherTab.postMessage('signed-in');
    await vi.waitFor(() => expect(refreshSession).toHaveBeenCalled());
    await Promise.resolve();

    expect(useAuthSessionStore.getState()).toMatchObject({ status: 'authenticated', user: USER });
    expect(useWorkspaceStore.getState().calls).toEqual({ 'member-1': 'Lean Support' });
  });

  it('a tab with no session, such as one partway through signing in, ignores the other tabs', () => {
    useAuthSessionStore.getState().clear();
    useVerificationChallengeStore
      .getState()
      .setChallenge({ mfaToken: 'mfa-1', email: 'user@example.com', resendAfterSeconds: 30 });
    const epoch = useAuthSessionStore.getState().epoch;

    otherTab.postMessage('signed-in');
    otherTab.postMessage('signed-out');

    expect(useAuthSessionStore.getState()).toMatchObject({ status: 'anonymous', epoch });
    expect(useVerificationChallengeStore.getState().challenge).not.toBeNull();
  });

  it('a refresh that brings back another user’s session is refused: no token kept, no retry', async () => {
    vi.mocked(refreshSession).mockResolvedValue(sessionFor('user-2'));
    const request = vi.fn<(token: string) => Promise<string>>().mockRejectedValue(tokenRejected());

    const error = await withAccessToken(request).catch((e: unknown) => e);

    expect(isSessionRejected(error)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(useAuthSessionStore.getState()).toMatchObject({
      status: 'anonymous',
      accessToken: null,
      user: null,
      sessionExpired: true,
    });
    expect(useWorkspaceStore.getState().calls).toEqual({});
  });

  it('a refreshed token whose user can not be read is refused the same way', async () => {
    vi.mocked(refreshSession).mockResolvedValue({ ...SESSION, accessToken: 'not-a-jwt' });
    const request = vi.fn<(token: string) => Promise<string>>().mockRejectedValue(tokenRejected());

    const error = await withAccessToken(request).catch((e: unknown) => e);

    expect(isSessionRejected(error)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(useAuthSessionStore.getState().accessToken).toBeNull();
  });

  it('a refresh for the same user continues the session as before', async () => {
    const renewed = accessToken('user-1', 2);
    vi.mocked(refreshSession).mockResolvedValue(sessionFor('user-1', 2));
    const request = vi
      .fn<(token: string) => Promise<string>>()
      .mockRejectedValueOnce(tokenRejected())
      .mockResolvedValue('ok');

    await expect(withAccessToken(request)).resolves.toBe('ok');

    expect(request).toHaveBeenLastCalledWith(renewed);
    expect(useAuthSessionStore.getState()).toMatchObject({
      status: 'authenticated',
      accessToken: renewed,
      user: USER,
    });
    expect(useWorkspaceStore.getState().calls).toEqual({ 'member-1': 'Lean Support' });
  });
});
