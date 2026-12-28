import { describe, expect, it } from 'vitest';
import { warnBeforeUnload } from './unsaved-changes';

type Listener = (event: BeforeUnloadEvent) => void;

function fakeWindow() {
  const listeners = new Set<Listener>();
  const target = {
    addEventListener: (type: string, listener: Listener) => {
      if (type === 'beforeunload') listeners.add(listener);
    },
    removeEventListener: (type: string, listener: Listener) => {
      if (type === 'beforeunload') listeners.delete(listener);
    },
  } as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;

  const unload = (): boolean => {
    const event = {
      defaultPrevented: false,
      returnValue: undefined as unknown,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const listener of listeners) listener(event as unknown as BeforeUnloadEvent);
    return event.defaultPrevented && Boolean(event.returnValue);
  };
  return { target, unload, count: () => listeners.size };
}

describe('warnBeforeUnload', () => {
  it('asks the browser to confirm leaving while the edits are unsaved', () => {
    const page = fakeWindow();
    warnBeforeUnload(page.target, () => false);

    expect(page.unload()).toBe(true);
  });

  it('lets the page go once the edits are saved', () => {
    const page = fakeWindow();
    warnBeforeUnload(page.target, () => true);

    expect(page.unload()).toBe(false);
  });

  it('reads whether the edits are saved when the page unloads', () => {
    const page = fakeWindow();
    let saved = false;
    warnBeforeUnload(page.target, () => saved);

    expect(page.unload()).toBe(true);
    saved = true;
    expect(page.unload()).toBe(false);
  });

  it('removes its listener on cleanup, so a clean or closed form no longer asks', () => {
    const page = fakeWindow();
    const cleanup = warnBeforeUnload(page.target, () => false);
    expect(page.count()).toBe(1);

    cleanup();

    expect(page.count()).toBe(0);
    expect(page.unload()).toBe(false);
  });
});
