import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/http';
import { latestRequest, simulationErrorStatus } from './simulation-request';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function outcome() {
  return { onDone: vi.fn<(value: string) => void>(), onError: vi.fn<(error: unknown) => void>() };
}

describe('latestRequest', () => {
  it('hands the result of the request to onDone', async () => {
    const requests = latestRequest();
    const handlers = outcome();
    await requests.run(() => Promise.resolve('run-1'), handlers);
    expect(handlers.onDone).toHaveBeenCalledWith('run-1');
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('hands an error from the current request to onError', async () => {
    const requests = latestRequest();
    const handlers = outcome();
    const error = new ApiError(502, 'failed', { code: 'simulation_failed' });
    await requests.run(() => Promise.reject(error), handlers);
    expect(handlers.onError).toHaveBeenCalledWith(error);
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it('aborts an older request and ignores its late answer', async () => {
    const requests = latestRequest();
    const older = deferred<string>();
    const olderHandlers = outcome();
    const newerHandlers = outcome();
    const signals: AbortSignal[] = [];

    const first = requests.run((signal) => {
      signals.push(signal);
      return older.promise;
    }, olderHandlers);
    const second = requests.run((signal) => {
      signals.push(signal);
      return Promise.resolve('newer');
    }, newerHandlers);
    await second;
    older.resolve('older');
    await first;

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(newerHandlers.onDone).toHaveBeenCalledWith('newer');
    expect(olderHandlers.onDone).not.toHaveBeenCalled();
    expect(olderHandlers.onError).not.toHaveBeenCalled();
  });

  it('ignores a late error from a request that was replaced', async () => {
    const requests = latestRequest();
    const older = deferred<string>();
    const olderHandlers = outcome();

    const first = requests.run(() => older.promise, olderHandlers);
    await requests.run(() => Promise.resolve('newer'), outcome());
    older.reject(new DOMException('Aborted', 'AbortError'));
    await first;

    expect(olderHandlers.onError).not.toHaveBeenCalled();
  });

  it('abort() cancels the request and reports nothing', async () => {
    const requests = latestRequest();
    const pending = deferred<string>();
    const handlers = outcome();
    let seen: AbortSignal | undefined;

    const running = requests.run((signal) => {
      seen = signal;
      return pending.promise;
    }, handlers);
    requests.abort();
    pending.resolve('too late');
    await running;

    expect(seen?.aborted).toBe(true);
    expect(handlers.onDone).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('accepts a new request after an abort', async () => {
    const requests = latestRequest();
    requests.abort();
    const handlers = outcome();
    await requests.run(() => Promise.resolve('fresh'), handlers);
    expect(handlers.onDone).toHaveBeenCalledWith('fresh');
  });
});

describe('simulationErrorStatus', () => {
  it('combines the message and whether a retry is offered', () => {
    expect(simulationErrorStatus(new ApiError(502, 'x', { code: 'simulation_failed' }))).toEqual({
      state: 'error',
      message: 'The AI simulation didn’t finish. Try again in a moment.',
      retryable: true,
    });
    expect(simulationErrorStatus(new ApiError(503, 'x', { code: 'llm_not_configured' }))).toEqual({
      state: 'error',
      message:
        'AI simulation isn’t set up on this server yet. Ask your administrator to add the AI key.',
      retryable: false,
    });
  });
});
