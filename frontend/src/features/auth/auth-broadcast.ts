export type AuthBroadcast = 'signed-in' | 'signed-out' | 'workspace-changed';

const CHANNEL_NAME = 'seventh-vote:auth';

let channel: BroadcastChannel | null | undefined;
let listening = false;

function authChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    try {
      channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL_NAME);
    } catch {
      channel = null;
    }
  }
  return channel;
}

function isAuthBroadcast(value: unknown): value is AuthBroadcast {
  return value === 'signed-in' || value === 'signed-out' || value === 'workspace-changed';
}

export function broadcastAuth(message: AuthBroadcast): void {
  try {
    authChannel()?.postMessage(message);
  } catch {
    // channel closed or blocked: the other tabs find out from the server instead
  }
}

export function listenForAuthBroadcasts(handle: (message: AuthBroadcast) => void): void {
  if (listening) return;
  const target = authChannel();
  if (target === null) return;
  listening = true;
  target.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (isAuthBroadcast(event.data)) handle(event.data);
  });
}
