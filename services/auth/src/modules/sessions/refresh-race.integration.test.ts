import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { sha256 } from '../../shared/utils/hashing.js';
import {
  createTestUser,
  randomClientIp,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';
import { REFRESH_COOKIE_NAME } from './session.cookie.js';

interface Reply {
  status: number;
  body: unknown;
  setCookie: string | undefined;
}

void describe('concurrent refreshes with one cookie', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;

  before(async () => {
    harness = await startTestHarness();
  });

  after(async () => {
    await harness.close();
  });

  async function refresh(cookie: string): Promise<Reply> {
    const response = await fetch(`${harness.baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': randomClientIp(),
        cookie: `${REFRESH_COOKIE_NAME}=${cookie}`,
      },
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === '' ? undefined : JSON.parse(text),
      setCookie: response.headers.getSetCookie().find((value) => value.startsWith(`${REFRESH_COOKIE_NAME}=`)),
    };
  }

  function cookieValue(setCookie: string | undefined): string {
    const value = setCookie === undefined ? undefined : /^sv_refresh=([^;]*)/.exec(setCookie)?.[1];
    if (value === undefined || value === '') throw new Error(`no refresh cookie was set: ${String(setCookie)}`);
    return decodeURIComponent(value);
  }

  async function untilBlocked(count: number): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const [row] = await harness.prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%refresh_tokens%'`;
      if ((row?.waiting ?? 0) >= count) return;
      if (Date.now() > deadline) throw new Error(`only ${String(row?.waiting ?? 0)} refreshes reached the lock`);
      await sleep(25);
    }
  }

  void test('one refresh rotates the cookie, the other gets 409, and no session is ended', async () => {
    const user = await createTestUser(harness.prisma);
    const issued = await harness.services.sessions.issue(user.id, null, false, user.securityVersion);
    let racing: Promise<Reply>[] = [];

    await harness.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM auth.refresh_tokens WHERE token_hash = ${sha256(issued.refreshToken)} FOR UPDATE`;
        racing = [refresh(issued.refreshToken), refresh(issued.refreshToken)];
        await untilBlocked(2);
      },
      { timeout: 20_000 },
    );
    const replies = await Promise.all(racing);

    assert.deepEqual(
      replies.map((reply) => reply.status).sort(),
      [200, 409],
      JSON.stringify(replies.map((reply) => reply.body)),
    );
    const winner = replies.find((reply) => reply.status === 200);
    const loser = replies.find((reply) => reply.status === 409);
    assert.deepEqual(loser?.body, { error: 'Session was refreshed by another request' });
    assert.equal(loser.setCookie, undefined, 'the losing tab keeps the cookie the winner set');

    const after = await harness.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(after.securityVersion, user.securityVersion, 'not treated as theft');
    assert.equal(await harness.prisma.auditLog.count({ where: { userId: user.id, action: 'auth.refresh_reuse' } }), 0);
    assert.equal(await harness.prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } }), 1);
    assert.equal((await refresh(cookieValue(winner?.setCookie))).status, 200, 'the session continues');
  });
});
