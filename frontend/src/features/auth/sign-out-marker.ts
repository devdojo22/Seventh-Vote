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
