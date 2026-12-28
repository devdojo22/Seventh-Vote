import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Role, type User, type Workspace } from '@prisma/client';
import { pino } from 'pino';
import type { AuditAction } from '../../modules/audit/audit.types.js';
import { PasswordHasher } from '../../modules/authentication/password-hasher.js';
import { OTP_LENGTH } from '../../modules/mfa/email-otp.service.js';
import {
  connectionRefused,
  deliveryTimedOut,
  startEmailOutageHarness,
  type EmailOutageHarness,
} from '../../testing/email-outage.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  randomClientIp,
  signIn,
  skipWithoutDatabase,
} from '../../testing/integration.js';
import type { EmailMessage } from './email-sender.js';

const PASSWORD = 'Original-password-1!';
const NEW_PASSWORD = 'Replacement-password-2!';
const CODE_SENDS_PER_WINDOW = 5;

interface Reply {
  status: number;
  body: unknown;
}

void describe('when an email cannot be sent', { skip: skipWithoutDatabase }, () => {
  let harness: EmailOutageHarness;
  let passwordHash: string;

  before(async () => {
    harness = await startEmailOutageHarness();
    passwordHash = await new PasswordHasher().hash(PASSWORD);
  });

  after(async () => {
    await harness.close();
  });

  async function send(
    method: string,
    path: string,
    options: { bearer?: string; body?: unknown; ip?: string } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-forwarded-for': options.ip ?? randomClientIp(),
    };
    if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
    const response = await fetch(`${harness.baseUrl}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === '' ? undefined : JSON.parse(text),
    };
  }

  function field(reply: Reply, name: string): unknown {
    if (typeof reply.body !== 'object' || reply.body === null) return undefined;
    const value: unknown = Reflect.get(reply.body, name);
    return value;
  }

  function text(reply: Reply, name: string): string {
    const value = field(reply, name);
    if (typeof value !== 'string') throw new Error(`no string "${name}" in ${JSON.stringify(reply.body)}`);
    return value;
  }

  function entriesFor(where: { userId?: string; workspaceId?: string }, action: AuditAction) {
    return harness.prisma.auditLog.findMany({
      where: { ...where, action },
      orderBy: { createdAt: 'asc' },
    });
  }

  async function userWithPassword(): Promise<User> {
    const user = await createTestUser(harness.prisma);
    return harness.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });
  }

  async function workspaceWithPrincipal(): Promise<{
    workspace: Workspace;
    principal: User;
    principalToken: string;
  }> {
    const workspace = await createTestWorkspace(harness.prisma);
    const principal = await createTestUser(harness.prisma);
    const membership = await addMember(harness.prisma, principal, workspace, Role.PRINCIPAL);
    return {
      workspace,
      principal,
      principalToken: await signIn(harness.services, principal, membership),
    };
  }

  function tokenIn(message: EmailMessage | undefined): string {
    const token = message === undefined ? undefined : /#token=([A-Za-z0-9_-]+)/.exec(message.html)?.[1];
    if (token === undefined) throw new Error('the email carries no link token');
    return token;
  }

  function lastCodeSentTo(email: string): string {
    const message = harness.sentEmails.findLast((sent) => sent.to === email);
    const code =
      message === undefined ? undefined : new RegExp(`>\\s*(\\d{${String(OTP_LENGTH)}})\\s*<`).exec(message.html)?.[1];
    if (code === undefined) throw new Error(`no verification code was sent to ${email}`);
    return code;
  }

  function login(user: User): Promise<Reply> {
    return send('POST', '/auth/login', {
      body: { email: user.email, password: PASSWORD, remember: false },
    });
  }

  function challengesOf(userId: string) {
    return harness.prisma.emailOtpChallenge.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async function eventually<T>(read: () => Promise<T> | T, done: (value: T) => boolean, what: string): Promise<T> {
    const deadline = Date.now() + 5000;
    for (;;) {
      const value = await read();
      if (done(value)) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await sleep(50);
    }
  }

  void describe('invitations', () => {
    void test('an Affiliate invitation whose email fails is withdrawn: 502, no usable link, and its seat is free', async () => {
      const { workspace, principal, principalToken } = await workspaceWithPrincipal();
      await harness.prisma.workspace.update({
        where: { id: workspace.id },
        data: { seatLimit: 1 },
      });
      const email = `affiliate-${randomUUID()}@example.com`;
      const ip = randomClientIp();
      harness.failEmailTo(email, deliveryTimedOut());

      const reply = await send('POST', `/auth/workspaces/${workspace.id}/invitations`, {
        bearer: principalToken,
        body: { email },
        ip,
      });

      assert.equal(reply.status, 502);
      assert.deepEqual(reply.body, {
        error: 'The invitation email could not be sent. Try again.',
      });
      const [invitation, ...more] = await harness.prisma.invitation.findMany({
        where: { workspaceId: workspace.id },
      });
      assert.equal(more.length, 0);
      assert.equal(invitation?.sentAt, null, 'never marked sent');
      assert.notEqual(invitation.revokedAt, null, 'withdrawn');
      const [failed, ...moreFailed] = await entriesFor({ workspaceId: workspace.id }, 'invitation.email_failed');
      assert.equal(moreFailed.length, 0);
      assert.equal(failed?.userId, principal.id);
      assert.equal(failed.ip, ip);
      assert.deepEqual(failed.meta, {
        invitationId: invitation.id,
        role: Role.AFFILIATE,
      });
      assert.equal((await entriesFor({ workspaceId: workspace.id }, 'invitation.created')).length, 0);

      const lostLink = tokenIn(harness.failedEmails.findLast((message) => message.to === email));
      assert.equal(
        (
          await send('POST', '/auth/invitations/inspect', {
            body: { token: lostLink },
          })
        ).status,
        400,
      );

      harness.restoreEmailTo(email);
      const retry = await send('POST', `/auth/workspaces/${workspace.id}/invitations`, {
        bearer: principalToken,
        body: { email },
      });
      assert.equal(retry.status, 201, JSON.stringify(retry.body));
      assert.equal((await entriesFor({ workspaceId: workspace.id }, 'invitation.created')).length, 1);
    });

    void test('a Principal invitation whose email fails is withdrawn and leaves the current Principal in place', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const admin = await createTestUser(harness.prisma, true);
      const email = `principal-${randomUUID()}@example.com`;
      harness.failEmailTo(email, connectionRefused());

      const reply = await send('POST', `/auth/admin/workspaces/${workspace.id}/principal`, {
        bearer: await signIn(harness.services, admin),
        body: { email },
      });

      assert.equal(reply.status, 502);
      assert.deepEqual(reply.body, {
        error: 'The invitation email could not be sent. Try again.',
      });
      const [invitation] = await harness.prisma.invitation.findMany({
        where: { workspaceId: workspace.id },
      });
      assert.notEqual(invitation?.revokedAt, null);
      const [failed] = await entriesFor({ workspaceId: workspace.id }, 'invitation.email_failed');
      assert.equal(failed?.userId, admin.id);
      assert.deepEqual(failed.meta, {
        invitationId: invitation?.id,
        role: Role.PRINCIPAL,
      });
      const kept = await harness.prisma.membership.findUnique({
        where: {
          userId_workspaceId: {
            userId: principal.id,
            workspaceId: workspace.id,
          },
        },
      });
      assert.equal(kept?.role, Role.PRINCIPAL);
      harness.restoreEmailTo(email);
    });
  });

  void describe('sign-in codes', () => {
    void test('a code whose email certainly never left is refunded: 503, unusable, and not counted toward the cap', async () => {
      const user = await userWithPassword();
      harness.failEmailTo(user.email, connectionRefused());

      for (let attempt = 0; attempt <= CODE_SENDS_PER_WINDOW; attempt += 1) {
        const reply = await login(user);
        assert.equal(reply.status, 503);
        assert.deepEqual(reply.body, {
          error: 'We could not send the verification email. Please try again.',
        });
      }

      const challenges = await challengesOf(user.id);
      assert.equal(challenges.length, CODE_SENDS_PER_WINDOW + 1);
      for (const challenge of challenges) {
        assert.notEqual(challenge.revokedAt, null, 'an unsent code is never usable');
        assert.notEqual(challenge.deliveryFailedAt, null, 'and is marked undelivered');
      }
      const failed = await entriesFor({ userId: user.id }, 'auth.otp_send_failed');
      assert.equal(failed.length, CODE_SENDS_PER_WINDOW + 1);
      assert.deepEqual(failed[0]?.meta, { purpose: 'LOGIN' });
      assert.equal((await entriesFor({ userId: user.id }, 'auth.otp_sent')).length, 0);

      harness.restoreEmailTo(user.email);
      const recovered = await login(user);
      assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
      const verify = await send('POST', '/auth/mfa/verify', {
        bearer: text(recovered, 'mfaToken'),
        body: { code: lastCodeSentTo(user.email) },
      });
      assert.equal(verify.status, 200, JSON.stringify(verify.body));
      const [sent] = await entriesFor({ userId: user.id }, 'auth.otp_sent');
      assert.deepEqual(sent?.meta, { purpose: 'LOGIN' });
    });

    void test('a code whose email may have gone out is revoked but still counts toward the cap', async () => {
      const user = await userWithPassword();
      harness.failEmailTo(user.email, deliveryTimedOut());

      for (let attempt = 0; attempt < CODE_SENDS_PER_WINDOW; attempt += 1) {
        assert.equal((await login(user)).status, 503);
      }
      for (const challenge of await challengesOf(user.id)) {
        assert.notEqual(challenge.revokedAt, null);
        assert.equal(challenge.deliveryFailedAt, null, 'not refunded: the email may have arrived');
      }

      harness.restoreEmailTo(user.email);
      const capped = await login(user);
      assert.equal(capped.status, 429);
      assert.deepEqual(capped.body, {
        error: 'Too many codes requested. Try again later.',
      });
      assert.equal(
        harness.sentEmails.filter((message) => message.to === user.email).length,
        0,
        'no code is sent past the cap',
      );
    });

    void test('a resend whose email fails gives 503 and leaves the earlier code working', async () => {
      const user = await userWithPassword();
      const first = await login(user);
      assert.equal(first.status, 200);
      const mfaToken = text(first, 'mfaToken');
      const firstCode = lastCodeSentTo(user.email);
      await harness.prisma.emailOtpChallenge.updateMany({
        where: { userId: user.id },
        data: { createdAt: new Date(Date.now() - 61_000) },
      });
      harness.failEmailTo(user.email, deliveryTimedOut());

      const resend = await send('POST', '/auth/mfa/resend', {
        bearer: mfaToken,
      });

      assert.equal(resend.status, 503);
      assert.deepEqual(resend.body, {
        error: 'We could not send the verification email. Please try again.',
      });
      const [original, unsent, ...more] = await challengesOf(user.id);
      assert.equal(more.length, 0);
      assert.equal(original?.revokedAt, null, 'the code already delivered is not replaced');
      assert.notEqual(unsent?.revokedAt, null, 'the new, unsent code is not usable');
      assert.equal((await entriesFor({ userId: user.id }, 'auth.otp_send_failed')).length, 1);

      harness.restoreEmailTo(user.email);
      const verify = await send('POST', '/auth/mfa/verify', {
        bearer: mfaToken,
        body: { code: firstCode },
      });
      assert.equal(verify.status, 200, JSON.stringify(verify.body));
    });
  });

  void describe('passwords', () => {
    void test('a reset whose email fails still answers 202 as for any address, and records the failure', async () => {
      const user = await userWithPassword();
      harness.failEmailTo(user.email, deliveryTimedOut());

      const reply = await send('POST', '/auth/password/forgot', {
        body: { email: user.email },
      });
      const unknown = await send('POST', '/auth/password/forgot', {
        body: { email: `nobody-${randomUUID()}@example.com` },
      });

      const expected = {
        message: 'If an account exists for this email, you will receive password-reset instructions.',
      };
      assert.equal(reply.status, 202);
      assert.deepEqual(reply.body, expected);
      assert.equal(unknown.status, 202);
      assert.deepEqual(unknown.body, expected, 'the reply does not tell a failed send from an unknown address');
      const [failed] = await eventually(
        () => entriesFor({ userId: user.id }, 'auth.password_reset_email_failed'),
        (found) => found.length > 0,
        'the reset email failure to be recorded',
      );
      assert.equal(failed?.meta, null);
      assert.equal((await entriesFor({ userId: user.id }, 'auth.password_reset_requested')).length, 1);
      assert.equal(
        (
          await harness.prisma.user.findUniqueOrThrow({
            where: { id: user.id },
          })
        ).passwordHash,
        passwordHash,
        'nothing about the account changed',
      );
      harness.restoreEmailTo(user.email);
    });

    void test('a password change succeeds even when its notice email cannot be sent', async () => {
      const user = await userWithPassword();
      const issued = await harness.services.sessions.issue(user.id, null, false, user.securityVersion);
      const claims = harness.services.tokens.verifyAccessToken(issued.body.accessToken);
      harness.failEmailTo(user.email, deliveryTimedOut());

      const session = await harness.services.passwordReset.changePassword(
        claims,
        user,
        PASSWORD,
        NEW_PASSWORD,
        issued.refreshToken,
        { ip: '203.0.113.20', log: pino({ level: 'silent' }) },
      );

      assert.equal(typeof session.body.accessToken, 'string');
      assert.notEqual(
        (
          await harness.prisma.user.findUniqueOrThrow({
            where: { id: user.id },
          })
        ).passwordHash,
        passwordHash,
      );
      assert.equal((await entriesFor({ userId: user.id }, 'auth.password_changed')).length, 1);
      await eventually(
        () => harness.failedEmails.filter((message) => message.to === user.email),
        (attempted) => attempted.length === 1,
        'the password-changed notice to be attempted',
      );
      harness.restoreEmailTo(user.email);
    });
  });
});
