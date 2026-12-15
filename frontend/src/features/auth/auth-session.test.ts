import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/http';
import { useAuthSessionStore } from '@/stores/auth-session-store';
import type { CurrentUser, SessionResponse } from './auth-api';
import { logoutSession, refreshSession, fetchCurrentUser } from './auth-api';
import { restoreSession, signOut, SignOutIncompleteError, startSession } from './auth-session';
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

/** An in-memory localStorage shared by "tabs" and "visits" in these tests. */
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
