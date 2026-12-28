import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { pino } from 'pino';
import { startCleanupJob } from './cleanup.job.js';
import type { CleanupCounts, CleanupRepository } from './cleanup.repository.js';

const FIRST_RUN_DELAY_MS = 60_000;
const INTERVAL_MS = 60 * 60 * 1000;
const NOW = new Date('2026-01-01T00:00:00Z');
const COUNTS: CleanupCounts = {
  refreshTokens: 1,
  passwordResetTokens: 2,
  emailOtpChallenges: 3,
  invitations: 4,
  loginAttempts: 5,
};

interface LogLine {
  level: number;
  msg: string;
  job?: string;
  deleted?: unknown;
}

function capturingLogger() {
  const lines: LogLine[] = [];
  const logger = pino(
    { level: 'debug', base: null, timestamp: false },
    {
      write: (line: string) => {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null && 'msg' in parsed && 'level' in parsed) {
          const { msg, level } = parsed;
          if (typeof msg === 'string' && typeof level === 'number') {
            lines.push({
              level,
              msg,
              ...('job' in parsed && typeof parsed.job === 'string' ? { job: parsed.job } : {}),
              ...('deleted' in parsed ? { deleted: parsed.deleted } : {}),
            });
          }
        }
      },
    },
  );
  return { logger, lines };
}

function scriptedRepository(results: (() => Promise<CleanupCounts | null>)[]) {
  const calls: Date[] = [];
  const repository: CleanupRepository = {
    run: (now) => {
      calls.push(now);
      const next = results.shift();
      return next === undefined ? Promise.resolve(COUNTS) : next();
    },
  };
  return { repository, calls };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

void describe('cleanup job schedule', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  void test('first runs a minute after start-up, then once per interval, until stopped', async () => {
    const { logger, lines } = capturingLogger();
    const { repository, calls } = scriptedRepository([]);
    const job = startCleanupJob(repository, { intervalMs: INTERVAL_MS }, logger, () => NOW);

    mock.timers.tick(FIRST_RUN_DELAY_MS - 1);
    assert.equal(calls.length, 0, 'nothing runs before the first delay');
    mock.timers.tick(1);
    await settle();
    assert.deepEqual(calls, [NOW], 'the first run, with the time it was given');
    assert.deepEqual(lines.at(-1), { level: 30, msg: 'cleanup finished', job: 'cleanup', deleted: COUNTS });

    mock.timers.tick(INTERVAL_MS - FIRST_RUN_DELAY_MS);
    await settle();
    assert.equal(calls.length, 2, 'the interval runs from start-up');

    job.stop();
    mock.timers.tick(INTERVAL_MS * 3);
    await settle();
    assert.equal(calls.length, 2, 'nothing runs after stop');
  });

  void test('a run skipped by the lock is logged at debug, and a failed run does not stop later runs', async () => {
    const { logger, lines } = capturingLogger();
    const { repository, calls } = scriptedRepository([
      () => Promise.resolve(null),
      () => Promise.reject(new Error('database unavailable')),
    ]);
    const job = startCleanupJob(repository, { intervalMs: INTERVAL_MS }, logger, () => NOW);

    mock.timers.tick(FIRST_RUN_DELAY_MS);
    await settle();
    assert.deepEqual(lines.at(-1), {
      level: 20,
      msg: 'cleanup skipped: another instance holds the lock',
      job: 'cleanup',
    });

    mock.timers.tick(INTERVAL_MS - FIRST_RUN_DELAY_MS);
    await settle();
    assert.deepEqual(lines.at(-1), { level: 50, msg: 'cleanup failed', job: 'cleanup' });

    mock.timers.tick(INTERVAL_MS);
    await settle();
    assert.equal(calls.length, 3);
    assert.equal(lines.at(-1)?.msg, 'cleanup finished');
    job.stop();
  });

  void test('a run still going when the next is due is not started twice', async () => {
    const { logger } = capturingLogger();
    let finish: (counts: CleanupCounts) => void = () => undefined;
    const { repository, calls } = scriptedRepository([
      () =>
        new Promise<CleanupCounts>((resolve) => {
          finish = resolve;
        }),
    ]);
    const job = startCleanupJob(repository, { intervalMs: FIRST_RUN_DELAY_MS }, logger, () => NOW);

    mock.timers.tick(FIRST_RUN_DELAY_MS);
    await settle();
    assert.equal(calls.length, 1, 'the first-run timer and the interval are due together: one run');
    mock.timers.tick(FIRST_RUN_DELAY_MS);
    await settle();
    assert.equal(calls.length, 1, 'the slow run is still going');

    finish(COUNTS);
    await settle();
    mock.timers.tick(FIRST_RUN_DELAY_MS);
    await settle();
    assert.equal(calls.length, 2, 'the next run starts once it has finished');
    job.stop();
  });
});
