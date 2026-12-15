import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Role, type User } from '@prisma/client';
import { pino } from 'pino';
import {
  ACCOUNT_CREDENTIAL_FAILURE_LIMIT,
  ACCOUNT_CREDENTIAL_WINDOW_MS,
  ACCOUNT_LOGIN_FAILURE_LIMIT,
  LOGIN_REQUESTS_NAMESPACE,
  LOGIN_REQUESTS_PER_IP_LIMIT,
  rateLimitKeyHash,
} from '../../shared/middleware/rate-limit.js';
import { sha256 } from '../../shared/utils/hashing.js';
import { OTP_LENGTH } from '../mfa/email-otp.service.js';
import { LOGOUT_ROTATION_GRACE_MS } from '../sessions/refresh-token.repository.js';
import { REFRESH_COOKIE_NAME } from '../sessions/session.cookie.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  randomClientIp,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';
import { PrismaLoginAttemptRepository } from './login-attempt.repository.js';
import { PasswordHasher } from './password-hasher.js';

const PASSWORD = 'Original-password-1!';
const NEW_PASSWORD = 'Replacement-password-2!';
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

interface Reply {
  status: number;
  body: unknown;
  refresh: string | undefined;
}

/**
 * Sign-in throttling and logout over HTTP, from chosen client addresses: someone guessing a password can't lock its
 * owner out, every sign-in (successful ones too) is capped per address, and logging out with an older cookie of a
 * session still ends the whole session.
 */
void describe('sign-in throttling and logout', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let passwordHash: string;
  let attempts: PrismaLoginAttemptRepository;

  before(async () => {
    harness = await startTestHarness();
    passwordHash = await new PasswordHasher().hash(PASSWORD);
    attempts = new PrismaLoginAttemptRepository(harness.prisma);
  });

  after(async () => {
    await harness.close();
  });

  async function send(
    path: string,
    from: string,
    options: { json?: unknown; bearer?: string; cookie?: string } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-forwarded-for': from };
    if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
    if (options.cookie !== undefined) headers['cookie'] = `${REFRESH_COOKIE_NAME}=${options.cookie}`;
    const response = await fetch(`${harness.baseUrl}${path}`, {
      method: 'POST',
      headers,
      ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
    });
    const text = await response.text();
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${REFRESH_COOKIE_NAME}=`));
    const refresh = cookie === undefined ? undefined : /^sv_refresh=([^;]+)/.exec(cookie)?.[1];
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text), refresh };
  }

  function field(value: unknown, name: string): unknown {
    if (typeof value !== 'object' || value === null) return undefined;
    const found: unknown = Reflect.get(value, name);
    return found;
  }

  function text(reply: Reply, name: string): string {
    const value = field(reply.body, name);
    if (typeof value !== 'string') throw new Error(`no "${name}" in ${JSON.stringify(reply.body)}`);
    return value;
  }

  function login(email: string, password: string, from: string): Promise<Reply> {
    return send('/auth/login', from, { json: { email, password } });
  }

  async function userWithPassword(): Promise<User> {
    const user = await createTestUser(harness.prisma);
    return harness.prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  }

  function lastCodeSentTo(email: string): string {
    const message = harness.sentEmails.findLast((sent) => sent.to === email);
    const code =
      message === undefined ? undefined : new RegExp(`>\\s*(\\d{${String(OTP_LENGTH)}})\\s*<`).exec(message.html)?.[1];
    if (code === undefined) throw new Error(`no verification code was sent to ${email}`);
    return code;
  }

  function lastResetTokenSentTo(email: string): string {
    const message = harness.sentEmails.findLast((sent) => sent.to === email);
    const token = message === undefined ? undefined : /#token=([A-Za-z0-9_-]+)/.exec(message.html)?.[1];
    if (token === undefined) throw new Error(`no reset email was sent to ${email}`);
    return token;
  }

  /** Counts `times` failed sign-ins for `email` from all addresses together, as if they came from many. */
  async function failFromAnywhere(email: string, times: number): Promise<void> {
    for (let attempt = 0; attempt < times; attempt += 1) {
      await attempts.hit(sha256(email), new Date(), ACCOUNT_CREDENTIAL_WINDOW_MS);
    }
  }

  async function signInFrom(user: User, from: string): Promise<{ accessToken: string; refresh: string }> {
    const challenge = await login(user.email, PASSWORD, from);
    assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
    const verified = await send('/auth/mfa/verify', from, {
      bearer: text(challenge, 'mfaToken'),
      json: { code: lastCodeSentTo(user.email) },
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    if (verified.refresh === undefined) throw new Error('no refresh cookie');
    return { accessToken: text(verified, 'accessToken'), refresh: verified.refresh };
  }

  void test('failed guesses from one address do not lock the owner out from theirs', async () => {
    const victim = await userWithPassword();
    const attacker = randomClientIp();
    let last: Reply | undefined;
    for (let guess = 0; guess <= ACCOUNT_CREDENTIAL_FAILURE_LIMIT; guess += 1) {
      last = await login(victim.email, `wrong-guess-${String(guess)}`, attacker);
    }
    assert.equal(last?.status, 429, 'the guessing address is throttled');
    assert.equal((await login(victim.email, PASSWORD, attacker)).status, 429, 'even with the right password there');

    const owner = await login(victim.email, PASSWORD, randomClientIp());
    assert.equal(owner.status, 200, `the owner signs in from their own address: ${JSON.stringify(owner.body)}`);
    assert.equal(field(owner.body, 'mfaRequired'), true);
  });

  void test('guessing spread over many addresses is still capped for the account', async () => {
    const victim = await userWithPassword();
    await failFromAnywhere(victim.email, ACCOUNT_LOGIN_FAILURE_LIMIT - 1);
    assert.equal((await login(victim.email, PASSWORD, randomClientIp())).status, 200, 'just under the cap');

    // The owner's success took back only its own count: the guesses before it still count, so one more reaches the cap.
    await failFromAnywhere(victim.email, 1);
    assert.equal((await login(victim.email, PASSWORD, randomClientIp())).status, 429, 'over the cap, from anywhere');
    const throttled = await harness.prisma.auditLog.count({ where: { action: 'auth.login_throttled' } });
    assert.ok(throttled > 0);

    // Resetting the password proves the mailbox and lifts the account's throttle.
    const from = randomClientIp();
    const context = { ip: from, log: pino({ level: 'silent' }) };
    await harness.services.passwordReset.requestReset(victim.email, context);
    await harness.services.passwordReset.resetPassword(lastResetTokenSentTo(victim.email), NEW_PASSWORD, context);
    assert.equal((await login(victim.email, NEW_PASSWORD, randomClientIp())).status, 200, 'after a reset');
  });

  void test('every sign-in counts toward the per-address cap, successful ones too', async () => {
    const user = await userWithPassword();
    const from = randomClientIp();
    // Fill the address's counter to two below the cap, then sign in successfully twice: the cap is then reached.
    for (let request = 0; request < LOGIN_REQUESTS_PER_IP_LIMIT - 2; request += 1) {
      await attempts.hit(rateLimitKeyHash(LOGIN_REQUESTS_NAMESPACE, from), new Date(), FIFTEEN_MINUTES_MS);
    }
    assert.equal((await login(user.email, PASSWORD, from)).status, 200);
    assert.equal((await login(user.email, PASSWORD, from)).status, 200);
    assert.equal((await login(user.email, PASSWORD, from)).status, 429, 'successful sign-ins were counted');
    assert.equal((await login(user.email, PASSWORD, randomClientIp())).status, 200, 'other addresses are unaffected');
  });

  void test('a reset on another device lifts the lock on the device that was locked out', async () => {
    const user = await userWithPassword();
    const laptop = randomClientIp();
    for (let guess = 0; guess <= ACCOUNT_CREDENTIAL_FAILURE_LIMIT; guess += 1) {
      await login(user.email, `wrong-guess-${String(guess)}`, laptop);
    }
    assert.equal((await login(user.email, PASSWORD, laptop)).status, 429, 'locked out on the laptop');

    const phone = { ip: randomClientIp(), log: pino({ level: 'silent' }) };
    await harness.services.passwordReset.requestReset(user.email, phone);
    await harness.services.passwordReset.resetPassword(lastResetTokenSentTo(user.email), NEW_PASSWORD, phone);
    // The laptop's address-wide failure limit (all emails, 15 minutes) is a separate limiter a reset doesn't lift.
    await attempts.clear(rateLimitKeyHash('login', laptop));
    const after = await login(user.email, NEW_PASSWORD, laptop);
    assert.equal(after.status, 200, `the laptop signs in after the reset: ${JSON.stringify(after.body)}`);
  });

  void test('requests from an address already over its own limit do not count toward the account cap', async () => {
    const user = await userWithPassword();
    const context = { ip: randomClientIp(), log: pino({ level: 'silent' }) };
    for (let guess = 0; guess < ACCOUNT_CREDENTIAL_FAILURE_LIMIT + 5; guess += 1) {
      const guess = { email: user.email, password: 'wrong', remember: false };
      await assert.rejects(harness.services.authentication.login(guess, context));
    }
    const account = await harness.prisma.loginAttempt.findUniqueOrThrow({ where: { keyHash: sha256(user.email) } });
    assert.equal(account.attempts, ACCOUNT_CREDENTIAL_FAILURE_LIMIT, 'only the requests the address was allowed');
  });

  /**
   * Signs `user` in on a phone and from `from`, then moves the second session on (a refresh, then a workspace switch)
   * while its first cookie is left behind, rotated `rotatedAgoMs` ago, and logs out with that cookie.
   */
  async function logOutWithRotatedCookie(user: User, rotatedAgoMs: number) {
    const phone = await signInFrom(user, randomClientIp());
    const before = await harness.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const first = await createTestWorkspace(harness.prisma);
    const second = await createTestWorkspace(harness.prisma);
    await addMember(harness.prisma, user, first, Role.PRINCIPAL);
    await addMember(harness.prisma, user, second, Role.AFFILIATE);
    const from = randomClientIp();
    const signedIn = await signInFrom(user, from);

    // The session moves on (a refresh, then a switch to the other workspace) while an older cookie is left behind.
    const refreshed = await send('/auth/refresh', from, { cookie: signedIn.refresh });
    assert.equal(refreshed.status, 200);
    const current = await harness.prisma.refreshToken.findFirstOrThrow({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    const target = current.workspaceId === first.id ? second : first;
    const switched = await send('/auth/session/workspace', from, {
      bearer: text(refreshed, 'accessToken'),
      cookie: refreshed.refresh ?? '',
      json: { workspaceId: target.id },
    });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));
    await harness.prisma.refreshToken.update({
      where: { tokenHash: sha256(signedIn.refresh) },
      data: { revokedAt: new Date(Date.now() - rotatedAgoMs) },
    });

    const logout = await send('/auth/logout', from, { cookie: signedIn.refresh });
    assert.equal(logout.status, 204);
    assert.equal((await send('/auth/refresh', from, { cookie: switched.refresh ?? '' })).status, 401);
    const me = await fetch(`${harness.baseUrl}/auth/me/access`, {
      headers: { authorization: `Bearer ${text(switched, 'accessToken')}` },
    });
    assert.equal(me.status, 401, 'the newest access token of that session stops working too');
    const after = await harness.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const recorded = async (action: string) =>
      harness.prisma.auditLog.findMany({ where: { userId: user.id, action } });
    return { from, phone, target, versionMoved: after.securityVersion - before.securityVersion, recorded };
  }

  void test('logging out with a cookie rotated moments ago (a tab racing a refresh) ends only that session', async () => {
    const user = await userWithPassword();
    const { from, phone, target, versionMoved, recorded } = await logOutWithRotatedCookie(
      user,
      LOGOUT_ROTATION_GRACE_MS / 2,
    );
    assert.equal((await send('/auth/refresh', from, { cookie: phone.refresh })).status, 200, 'the phone stays');
    assert.equal(versionMoved, 0);
    assert.equal((await recorded('auth.refresh_reuse')).length, 0, 'no theft alarm');
    const logouts = await recorded('auth.logout');
    assert.equal(logouts.length, 1);
    assert.equal(logouts[0]?.workspaceId, target.id, 'recorded in the workspace the session was in');
  });

  void test('logging out with a cookie rotated away long ago is reuse: every session of the user ends', async () => {
    const user = await userWithPassword();
    const { from, phone, target, versionMoved, recorded } = await logOutWithRotatedCookie(
      user,
      LOGOUT_ROTATION_GRACE_MS + 1000,
    );
    assert.equal(await harness.prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } }), 0);
    assert.equal((await send('/auth/refresh', from, { cookie: phone.refresh })).status, 401, 'other sessions end');
    assert.equal(versionMoved, 1, 'as for a reused token at refresh');
    const reuse = await recorded('auth.refresh_reuse');
    assert.equal(reuse.length, 1);
    assert.equal(reuse[0]?.workspaceId, target.id, 'recorded in the workspace the session was in');
    assert.equal((await recorded('auth.logout')).length, 0);
  });

  void test('logging out with a cookie a workspace switch left behind ends only that session', async () => {
    const user = await userWithPassword();
    const first = await createTestWorkspace(harness.prisma);
    const second = await createTestWorkspace(harness.prisma);
    await addMember(harness.prisma, user, first, Role.PRINCIPAL);
    await addMember(harness.prisma, user, second, Role.AFFILIATE);
    const phone = await signInFrom(user, randomClientIp());
    const from = randomClientIp();
    const signedIn = await signInFrom(user, from);
    const current = await harness.prisma.refreshToken.findFirstOrThrow({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    const target = current.workspaceId === first.id ? second : first;
    const switched = await send('/auth/session/workspace', from, {
      bearer: signedIn.accessToken,
      cookie: signedIn.refresh,
      json: { workspaceId: target.id },
    });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));

    assert.equal((await send('/auth/logout', from, { cookie: signedIn.refresh })).status, 204);
    assert.equal((await send('/auth/refresh', from, { cookie: switched.refresh ?? '' })).status, 401);
    assert.equal((await send('/auth/refresh', randomClientIp(), { cookie: phone.refresh })).status, 200);
    assert.equal(await harness.prisma.auditLog.count({ where: { userId: user.id, action: 'auth.logout' } }), 1);
  });

  void test('logging out ends only that session, not the user’s other sessions', async () => {
    const user = await userWithPassword();
    const laptop = await signInFrom(user, randomClientIp());
    const phone = await signInFrom(user, randomClientIp());
    assert.equal((await send('/auth/logout', randomClientIp(), { cookie: laptop.refresh })).status, 204);
    assert.equal((await send('/auth/refresh', randomClientIp(), { cookie: laptop.refresh })).status, 401);
    assert.equal((await send('/auth/refresh', randomClientIp(), { cookie: phone.refresh })).status, 200);
  });
});
