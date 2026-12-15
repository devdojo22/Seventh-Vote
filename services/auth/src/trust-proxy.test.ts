import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { describe, test } from 'node:test';
import { pino } from 'pino';
import { createApp } from './app.js';
import { ConfigurationError, loadConfig } from './config/environment.js';
import { createPrismaRepositories, createServices } from './dependencies.js';
import { createPrismaClient } from './infrastructure/database/prisma.client.js';
import type { LoginAttemptRepository } from './modules/authentication/login-attempt.repository.js';
import { LOGIN_REQUESTS_NAMESPACE, rateLimitKeyHash } from './shared/middleware/rate-limit.js';

/**
 * Which client address the sign-in rate limit counts against, for TRUST_PROXY_HOPS. Production has two proxies
 * (CloudPanel's nginx, then the gateway), each adding the address it got the request from to X-Forwarded-For.
 * No database: the rate-limit counters are recorded in memory, and the sign-in itself stops at validation.
 */

const UNUSED_DATABASE = 'postgresql://unused:unused@127.0.0.1:1/unused?schema=auth';
const BASE_ENV = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: UNUSED_DATABASE,
  JWT_SECRET: 'unit-test-jwt-secret-not-for-real-use-000',
  OTP_HMAC_KEY: 'unit-test-otp-key-not-for-real-use-000000',
  RESEND_API_KEY: 'unused-in-tests',
  EMAIL_FROM_ADDRESS: 'no-reply@example.com',
  APP_BASE_URL: 'http://localhost',
};

const CLIENT = '203.0.113.7';
const OTHER_CLIENT = '198.51.100.9';
const FORGED = '6.6.6.6';
// The address the gateway sees CloudPanel's requests come from (the Docker network's host side).
const DOCKER_HOST = '172.18.0.1';

/** Runs `body` against an app with this TRUST_PROXY_HOPS; `signIn` returns the address the limit counted. */
async function withApp(
  hops: string | undefined,
  body: (signIn: (forwardedFor: string) => Promise<string>) => Promise<void>,
): Promise<void> {
  const counted: string[] = [];
  const counters: LoginAttemptRepository = {
    hit: (keyHash) => {
      counted.push(keyHash);
      return Promise.resolve({ attempts: 1, windowStartedAt: new Date() });
    },
    count: () => Promise.resolve(0),
    undo: () => Promise.resolve(),
    clear: () => Promise.resolve(),
  };
  const config = loadConfig({ ...BASE_ENV, ...(hops === undefined ? {} : { TRUST_PROXY_HOPS: hops }) });
  const prisma = createPrismaClient(UNUSED_DATABASE);
  const repositories = createPrismaRepositories(prisma);
  const app = createApp({
    config,
    logger: pino({ level: 'silent' }),
    services: createServices(config, repositories, { send: () => Promise.resolve() }),
    checkDatabase: () => Promise.resolve(),
    rateLimitCounters: counters,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('test server has no TCP address');

  const candidates = [CLIENT, OTHER_CLIENT, FORGED, DOCKER_HOST, '127.0.0.1'];
  const signIn = async (forwardedFor: string): Promise<string> => {
    counted.length = 0;
    const response = await fetch(`http://127.0.0.1:${String(address.port)}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwardedFor },
      body: '{}',
    });
    assert.equal(response.status, 400, 'stops at validation, after the rate limit');
    const ip = candidates.find((c) => counted.includes(rateLimitKeyHash(LOGIN_REQUESTS_NAMESPACE, c)));
    assert.ok(ip, `the sign-in limit counted none of ${candidates.join(', ')}`);
    return ip;
  };

  try {
    await body(signIn);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await prisma.$disconnect();
  }
}

void describe('client address behind proxies (TRUST_PROXY_HOPS)', () => {
  void test('production, 2 hops: each client is limited on its own address, not the proxy’s', async () => {
    await withApp('2', async (signIn) => {
      assert.equal(await signIn(`${CLIENT}, ${DOCKER_HOST}`), CLIENT);
      assert.equal(await signIn(`${OTHER_CLIENT}, ${DOCKER_HOST}`), OTHER_CLIENT);
    });
  });

  void test('production, 2 hops: an address the client forges in X-Forwarded-For is ignored', async () => {
    await withApp('2', async (signIn) => {
      assert.equal(await signIn(`${FORGED}, ${CLIENT}, ${DOCKER_HOST}`), CLIENT);
    });
  });

  void test('1 hop (the old setting) behind 2 proxies puts every client on one shared limit', async () => {
    await withApp('1', async (signIn) => {
      assert.equal(await signIn(`${CLIENT}, ${DOCKER_HOST}`), DOCKER_HOST);
      assert.equal(await signIn(`${OTHER_CLIENT}, ${DOCKER_HOST}`), DOCKER_HOST);
    });
  });

  void test('local, default 1 hop (gateway only): the client is found and a forged address ignored', async () => {
    await withApp(undefined, async (signIn) => {
      assert.equal(await signIn(CLIENT), CLIENT);
      assert.equal(await signIn(`${FORGED}, ${CLIENT}`), CLIENT);
    });
  });

  void test('TRUST_PROXY_HOPS must be a whole number from 0 to 5', () => {
    assert.equal(loadConfig(BASE_ENV).trustProxyHops, 1);
    assert.equal(loadConfig({ ...BASE_ENV, TRUST_PROXY_HOPS: '' }).trustProxyHops, 1);
    assert.equal(loadConfig({ ...BASE_ENV, TRUST_PROXY_HOPS: '2' }).trustProxyHops, 2);
    for (const bad of ['-1', '6', '1.5', 'two']) {
      assert.throws(() => loadConfig({ ...BASE_ENV, TRUST_PROXY_HOPS: bad }), ConfigurationError, bad);
    }
  });
});
