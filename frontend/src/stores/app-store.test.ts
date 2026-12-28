import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from './app-store';

const show = (...args: Parameters<ReturnType<typeof useAppStore.getState>['showToast']>) =>
  useAppStore.getState().showToast(...args);
const current = () => useAppStore.getState().toast;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  useAppStore.setState({ toast: null });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('toasts', () => {
  it('are a success by default, and clear after 1.8 s', () => {
    show('Vote rules saved');
    expect(current()).toEqual({ message: 'Vote rules saved', tone: 'success' });

    vi.advanceTimersByTime(1799);
    expect(current()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(current()).toBeNull();
  });

  it('keep an error after 1.8 s', () => {
    show('The PDF couldn’t be created. Try again.', 'error');
    expect(current()).toEqual({
      message: 'The PDF couldn’t be created. Try again.',
      tone: 'error',
    });

    vi.advanceTimersByTime(1800);
    expect(current()?.tone).toBe('error');
  });

  it('clear an error after 6 s', () => {
    show('The PDF couldn’t be created. Try again.', 'error');

    vi.advanceTimersByTime(5999);
    expect(current()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(current()).toBeNull();
  });

  it('replace the current toast and restart the timer, so an older timer never clears a newer one', () => {
    show('The PDF couldn’t be created. Try again.', 'error');
    vi.advanceTimersByTime(5000);
    show('Vote rules saved');
    expect(current()).toEqual({ message: 'Vote rules saved', tone: 'success' });

    vi.advanceTimersByTime(1000);
    expect(current()?.message).toBe('Vote rules saved');
    vi.advanceTimersByTime(800);
    expect(current()).toBeNull();

    show('Vote rules saved');
    vi.advanceTimersByTime(1000);
    show('Run a council session first', 'error');
    vi.advanceTimersByTime(800);
    expect(current()?.tone).toBe('error');
    vi.advanceTimersByTime(5200);
    expect(current()).toBeNull();
  });

  it('called with only a message, behave as before: replaced by the next one, which restarts the 1.8 s', () => {
    show('Officer added');
    vi.advanceTimersByTime(1000);
    show('Officer term updated');
    vi.advanceTimersByTime(1000);
    expect(current()).toEqual({ message: 'Officer term updated', tone: 'success' });
    vi.advanceTimersByTime(800);
    expect(current()).toBeNull();
  });
});
