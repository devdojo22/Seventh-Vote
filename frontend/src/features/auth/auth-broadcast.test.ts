import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

const loadModule = () => import('./auth-broadcast');

describe('auth broadcast between tabs', () => {
  beforeEach(() => {
    vi.resetModules();
    FakeChannel.open = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reaches the other tabs, and not the tab that sent it', async () => {
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    const { broadcastAuth, listenForAuthBroadcasts } = await loadModule();
    const ownHandler = vi.fn();
    listenForAuthBroadcasts(ownHandler);
    const otherTab = new FakeChannel('seventh-vote:auth');
    const received: unknown[] = [];
    otherTab.addEventListener('message', (event) => received.push(event.data));

    broadcastAuth('signed-out');
    broadcastAuth('signed-in');

    expect(received).toEqual(['signed-out', 'signed-in']);
    expect(ownHandler).not.toHaveBeenCalled();
  });

  it('listens once per tab, and passes on only sign-in and sign-out messages', async () => {
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    const { listenForAuthBroadcasts } = await loadModule();
    const first = vi.fn();
    const second = vi.fn();
    listenForAuthBroadcasts(first);
    listenForAuthBroadcasts(second);
    const otherTab = new FakeChannel('seventh-vote:auth');

    otherTab.postMessage('signed-in');
    otherTab.postMessage('hello');
    otherTab.postMessage({ type: 'signed-out' });

    expect(first).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith('signed-in');
    expect(second).not.toHaveBeenCalled();
  });

  it('does nothing, without failing, where BroadcastChannel is missing', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const { broadcastAuth, listenForAuthBroadcasts } = await loadModule();
    expect(() => broadcastAuth('signed-out')).not.toThrow();
    expect(() => listenForAuthBroadcasts(vi.fn())).not.toThrow();
  });

  it('does nothing, without failing, where opening the channel is blocked', async () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new DOMException('Blocked', 'SecurityError');
        }
      },
    );
    const { broadcastAuth, listenForAuthBroadcasts } = await loadModule();
    expect(() => broadcastAuth('signed-in')).not.toThrow();
    expect(() => listenForAuthBroadcasts(vi.fn())).not.toThrow();
  });
});
