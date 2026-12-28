import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { User } from '@prisma/client';
import type { AuditAction } from '../audit/audit.types.js';
import { PasswordHasher } from '../authentication/password-hasher.js';
import {
  randomClientIp,
  createTestUser,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';
import { OTP_LENGTH, OTP_RESEND_COOLDOWN_SECONDS, SIGN_IN_ENDED } from './email-otp.service.js';

const PASSWORD = 'Original-password-1!';
const CODE_SENDS_PER_WINDOW = 5;
const WRONG_CODES_ALLOWED = 5;

interface Reply {
  status: number;
  body: unknown;
}

void describe('sign-in code rules over HTTP', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let passwordHash: string;

  before(async () => {
    harness = await startTestHarness();
    passwordHash = await new PasswordHasher().hash(PASSWORD);
  });

  after(async () => {
    await harness.close();
  });

  async function send(method: string, path: string, options: { bearer?: string; body?: unknown } = {}): Promise<Reply> {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-forwarded-for': randomClientIp() };
    if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
    const response = await fetch(`${harness.baseUrl}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
  }

  function field(value: unknown, name: string): unknown {
    if (typeof value !== 'object' || value === null) return undefined;
    const found: unknown = Reflect.get(value, name);
    return found;
  }

  function text(reply: Reply, name: string): string {
    const value = field(reply.body, name);
    if (typeof value !== 'string') throw new Error(`no string "${name}" in ${JSON.stringify(reply.body)}`);
    return value;
  }

  async function userWithPassword(): Promise<User> {
    const user = await createTestUser(harness.prisma);
    return harness.prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  }

  function emailsTo(user: User) {
    return harness.sentEmails.filter((message) => message.to === user.email);
  }

  function lastCodeSentTo(user: User): string {
    const message = emailsTo(user).at(-1);
    const code =
      message === undefined ? undefined : new RegExp(`>\\s*(\\d{${String(OTP_LENGTH)}})\\s*<`).exec(message.html)?.[1];
    if (code === undefined) throw new Error(`no verification code was sent to ${user.email}`);
    return code;
  }

  function wrongCodeFor(user: User): string {
    return lastCodeSentTo(user) === '0'.repeat(OTP_LENGTH) ? '1'.repeat(OTP_LENGTH) : '0'.repeat(OTP_LENGTH);
  }

  async function startSignIn(user: User): Promise<string> {
    const reply = await send('POST', '/auth/login', {
      body: { email: user.email, password: PASSWORD, remember: false },
    });
    assert.equal(reply.status, 200, `login: ${JSON.stringify(reply.body)}`);
    return text(reply, 'mfaToken');
  }

  async function waitOutCooldown(user: User): Promise<void> {
    const challenges = await harness.prisma.emailOtpChallenge.findMany({ where: { userId: user.id } });
    for (const challenge of challenges) {
      await harness.prisma.emailOtpChallenge.update({
        where: { id: challenge.id },
        data: { createdAt: new Date(challenge.createdAt.getTime() - (OTP_RESEND_COOLDOWN_SECONDS + 1) * 1000) },
      });
    }
  }

  function resend(mfaToken: string): Promise<Reply> {
    return send('POST', '/auth/mfa/resend', { bearer: mfaToken });
  }

  function verify(mfaToken: string, code: string): Promise<Reply> {
    return send('POST', '/auth/mfa/verify', { bearer: mfaToken, body: { code } });
  }

  function entries(userId: string, action: AuditAction) {
    return harness.prisma.auditLog.findMany({ where: { userId, action }, orderBy: { createdAt: 'asc' } });
  }

  function challengeCount(userId: string): Promise<number> {
    return harness.prisma.emailOtpChallenge.count({ where: { userId } });
  }

  function liveSessions(userId: string): Promise<number> {
    return harness.prisma.refreshToken.count({ where: { userId, revokedAt: null } });
  }

  void describe('resending a code', () => {
    void test('inside the cooldown it is refused with how long to wait, and nothing is sent', async () => {
      const user = await userWithPassword();
      const mfaToken = await startSignIn(user);

      const reply = await resend(mfaToken);

      assert.equal(reply.status, 429);
      const wait = field(field(reply.body, 'details'), 'retryAfterSeconds');
      assert.ok(typeof wait === 'number' && Number.isInteger(wait), `retryAfterSeconds: ${String(wait)}`);
      assert.ok(wait >= 1 && wait <= OTP_RESEND_COOLDOWN_SECONDS);
      assert.deepEqual(reply.body, {
        error: 'Please wait before requesting another code',
        code: 'resend_cooldown',
        details: { retryAfterSeconds: wait },
      });
      assert.equal(await challengeCount(user.id), 1, 'no second code was stored');
      assert.equal(emailsTo(user).length, 1);
      assert.equal((await entries(user.id, 'auth.otp_sent')).length, 1);
    });

    void test('after the cooldown a new code is sent and replaces the old one', async () => {
      const user = await userWithPassword();
      const firstToken = await startSignIn(user);
      const firstCode = lastCodeSentTo(user);
      await waitOutCooldown(user);

      const reply = await resend(firstToken);

      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      const secondToken = text(reply, 'mfaToken');
      assert.deepEqual(reply.body, {
        mfaRequired: true,
        mfaToken: secondToken,
        resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      });
      assert.equal(emailsTo(user).length, 2);
      assert.equal((await entries(user.id, 'auth.otp_sent')).length, 2);

      const old = await verify(firstToken, firstCode);
      assert.equal(old.status, 410);
      assert.deepEqual(old.body, { error: 'This code has expired or was replaced. Request a new code.' });
      const [failed] = await entries(user.id, 'auth.mfa_failed');
      assert.deepEqual(failed?.meta, { purpose: 'LOGIN', reason: 'no-longer-valid' });

      assert.equal((await verify(secondToken, lastCodeSentTo(user))).status, 200);
    });

    void test('a resend from a sign-in already replaced by another resend is refused: that sign-in has ended', async () => {
      const user = await userWithPassword();
      const firstToken = await startSignIn(user);
      await waitOutCooldown(user);
      assert.equal((await resend(firstToken)).status, 200);
      await waitOutCooldown(user);
      const before = await challengeCount(user.id);

      const reply = await resend(firstToken);

      assert.equal(reply.status, 401);
      assert.deepEqual(reply.body, { error: SIGN_IN_ENDED });
      assert.equal(await challengeCount(user.id), before, 'the refused code was rolled back');
    });

    void test('the send cap stops one code more than the window allows, and the last code still works', async () => {
      const user = await userWithPassword();
      let mfaToken = await startSignIn(user);
      for (let sent = 1; sent < CODE_SENDS_PER_WINDOW; sent += 1) {
        await waitOutCooldown(user);
        const reply = await resend(mfaToken);
        assert.equal(reply.status, 200, `resend ${String(sent)}: ${JSON.stringify(reply.body)}`);
        mfaToken = text(reply, 'mfaToken');
      }
      await waitOutCooldown(user);

      const capped = await resend(mfaToken);

      assert.equal(capped.status, 429);
      assert.deepEqual(capped.body, { error: 'Too many codes requested. Try again later.' });
      assert.equal(await challengeCount(user.id), CODE_SENDS_PER_WINDOW);
      assert.equal(emailsTo(user).length, CODE_SENDS_PER_WINDOW);
      assert.equal((await verify(mfaToken, lastCodeSentTo(user))).status, 200, 'the sign-in can still finish');
    });

    void test('a sign-in started before the security version moved is refused at resend and at verify', async () => {
      const user = await userWithPassword();
      const mfaToken = await startSignIn(user);
      const code = lastCodeSentTo(user);
      await harness.prisma.user.update({ where: { id: user.id }, data: { securityVersion: { increment: 1 } } });
      await waitOutCooldown(user);

      const resent = await resend(mfaToken);
      assert.equal(resent.status, 401);
      assert.deepEqual(resent.body, { error: SIGN_IN_ENDED });
      const verified = await verify(mfaToken, code);
      assert.equal(verified.status, 401);
      assert.deepEqual(verified.body, { error: SIGN_IN_ENDED });

      const failures = await entries(user.id, 'auth.mfa_failed');
      assert.deepEqual(
        failures.map((entry) => entry.meta),
        [
          { purpose: 'LOGIN', reason: 'stale-token' },
          { purpose: 'LOGIN', reason: 'stale-token' },
        ],
      );
      assert.equal(emailsTo(user).length, 1, 'no new code was sent');
      assert.equal(await liveSessions(user.id), 0);
    });
  });

  void describe('checking a code', () => {
    void test('a wrong code is refused with invalid_code, audited, and counted as one attempt', async () => {
      const user = await userWithPassword();
      const mfaToken = await startSignIn(user);

      const reply = await verify(mfaToken, wrongCodeFor(user));

      assert.equal(reply.status, 401);
      assert.deepEqual(reply.body, { error: 'Invalid code', code: 'invalid_code' });
      const [failed, ...more] = await entries(user.id, 'auth.mfa_failed');
      assert.equal(more.length, 0);
      assert.deepEqual(failed?.meta, { purpose: 'LOGIN', reason: 'invalid-code' });
      const [challenge] = await harness.prisma.emailOtpChallenge.findMany({ where: { userId: user.id } });
      assert.equal(challenge?.attempts, 1);
      assert.equal(await liveSessions(user.id), 0);
    });

    void test('after five wrong codes even the right one is refused, until a new code is requested', async () => {
      const user = await userWithPassword();
      const mfaToken = await startSignIn(user);
      const rightCode = lastCodeSentTo(user);
      for (let attempt = 0; attempt < WRONG_CODES_ALLOWED; attempt += 1) {
        const reply = await verify(mfaToken, wrongCodeFor(user));
        assert.equal(reply.status, 401, `attempt ${String(attempt + 1)}: ${JSON.stringify(reply.body)}`);
      }

      const exhausted = await verify(mfaToken, rightCode);

      assert.equal(exhausted.status, 429);
      assert.deepEqual(exhausted.body, {
        error: 'Too many incorrect codes. Request a new code.',
        code: 'too_many_attempts',
      });
      assert.equal(await liveSessions(user.id), 0, 'no session from an exhausted code');
      const failures = await entries(user.id, 'auth.mfa_failed');
      assert.equal(failures.length, WRONG_CODES_ALLOWED + 1);
      assert.deepEqual(failures.at(-1)?.meta, { purpose: 'LOGIN', reason: 'too-many-attempts' });

      await waitOutCooldown(user);
      const resent = await resend(mfaToken);
      assert.equal(resent.status, 200, JSON.stringify(resent.body));
      assert.equal((await verify(text(resent, 'mfaToken'), lastCodeSentTo(user))).status, 200);
    });
  });
});
