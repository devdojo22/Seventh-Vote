/**
 * Remembers, across tabs and visits, that the user signed out but the server may not have ended the session yet
 * (the logout request failed or never finished). While it is set, no tab may quietly sign back in with the refresh
 * cookie: on a shared computer the next person would otherwise land in the previous user's account. It holds no
 * data, only the fact; a new sign-in clears it.
 */
const KEY = 'seventh-vote:sign-out-pending';

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function isSignOutPending(): boolean {
  try {
    const store = storage();
    return store !== null && store.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

export function setSignOutPending(pending: boolean): void {
  try {
    if (pending) storage()?.setItem(KEY, '1');
    else storage()?.removeItem(KEY);
  } catch {
    // storage full or blocked: the server-side logout is then the only guard, as before
  }
}
