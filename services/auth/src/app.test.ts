import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { pino } from 'pino';
import { createApp, HEALTH_PATH } from './app.js';
import { loadConfig } from './config/environment.js';
import { createPrismaRepositories, createServices } from './dependencies.js';
import { createPrismaClient } from './infrastructure/database/prisma.client.js';

/** The health endpoint and its logging, with the database check stubbed: no database is needed. */
void describe('health endpoint', () => {
  const lines: string[] = [];
  let databaseUp = true;
  let server: Server;
  let baseUrl: string;
  const prisma = createPrismaClient('postgresql://unused:unused@127.0.0.1:1/unused?schema=auth');

  before(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused?schema=auth',
      JWT_SECRET: 'unit-test-jwt-secret-not-for-real-use-000',
      OTP_HMAC_KEY: 'unit-test-otp-key-not-for-real-use-000000',
      RESEND_API_KEY: 'unused-in-tests',
      EMAIL_FROM_ADDRESS: 'no-reply@example.com',
      APP_BASE_URL: 'http://localhost',
    });
    const repositories = createPrismaRepositories(prisma);
    const services = createServices(config, repositories, { send: () => Promise.resolve() });
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const app = createApp({
      config,
      logger,
      services,
      checkDatabase: () => (databaseUp ? Promise.resolve() : Promise.reject(new Error('database down (test)'))),
      rateLimitCounters: repositories.loginAttempts,
    });
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => {
        resolve(listening);
      });
    });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('test server has no TCP address');
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await prisma.$disconnect();
  });

  async function get(path: string): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`${baseUrl}${path}`);
    return { status: response.status, body: await response.json() };
  }

  /** Waits until a log line mentions `text`, so the lines before it are all written. */
  async function logged(text: string): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (lines.some((line) => line.includes(text))) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`nothing logged with ${text}`);
  }

  function linesFor(path: string): string[] {
    return lines.filter((line) => line.includes(`"url":"${path}`));
  }

  void test('reports ok while the database answers, without a request-log line per poll', async () => {
    lines.length = 0;
    for (let poll = 0; poll < 3; poll += 1) {
      assert.deepEqual(await get(HEALTH_PATH), { status: 200, body: { status: 'ok' } });
    }
    assert.deepEqual(await get(`${HEALTH_PATH}?probe=1`), { status: 200, body: { status: 'ok' } });
    // Other requests are still logged: once this one is, any health line would have been too.
    assert.equal((await get('/auth/not-a-route')).status, 404);
    await logged('/auth/not-a-route');
    assert.deepEqual(linesFor(HEALTH_PATH), []);
  });

  void test('reports 503 while the database is down, and logs that', async () => {
    lines.length = 0;
    databaseUp = false;
    try {
      assert.deepEqual(await get(HEALTH_PATH), { status: 503, body: { status: 'unavailable' } });
      await logged('health check: database unreachable');
      const warning = lines.find((line) => line.includes('health check: database unreachable')) ?? '';
      assert.match(warning, /"level":40/, 'logged as a warning');
      assert.match(warning, /database down \(test\)/, 'with the cause');
    } finally {
      databaseUp = true;
    }
    assert.equal((await get(HEALTH_PATH)).status, 200, 'healthy again once the database answers');
  });
});
