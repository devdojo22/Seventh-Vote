import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Role, type User } from '@prisma/client';
import { pino } from 'pino';
import type { AuditAction } from '../../modules/audit/audit.types.js';
import { PasswordHasher } from '../../modules/authentication/password-hasher.js';
import { REFRESH_COOKIE_NAME } from '../../modules/sessions/session.cookie.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  randomClientIp,
  signIn,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';

const PASSWORD = 'Original-password-1!';
const NEW_PASSWORD = 'Replacement-password-2!';
const INVALID_RESET_LINK = 'This password reset link is invalid or has expired. Request a new one.';
const silent = { log: pino({ level: 'silent' }) };

interface Reply {
  status: number;
  body: unknown;
}

void describe('API error replies', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let passwordHash: string;

  before(async () => {
    harness = await startTestHarness();
    passwordHash = await new PasswordHasher().hash(PASSWORD);
  });

  after(async () => {
    await harness.close();
  });

  async function send(
    method: string,
    path: string,
    options: { bearer?: string; cookie?: string; body?: unknown; ip?: string } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-forwarded-for': options.ip ?? randomClientIp(),
    };
    if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
    if (options.cookie !== undefined) headers['cookie'] = `${REFRESH_COOKIE_NAME}=${options.cookie}`;
    const response = await fetch(`${harness.baseUrl}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
  }

  function assertReply(reply: Reply, status: number, body: unknown): void {
    assert.equal(reply.status, status, `expected ${String(status)}: ${JSON.stringify(reply.body)}`);
    assert.deepEqual(reply.body, body);
  }

  function entries(where: { userId?: string | null; ip?: string }, action: AuditAction) {
    return harness.prisma.auditLog.findMany({ where: { ...where, action }, orderBy: { createdAt: 'asc' } });
  }

  async function userWithPassword(): Promise<User> {
    const user = await createTestUser(harness.prisma);
    return harness.prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  }

  function resetTokenSentTo(email: string): string {
    const message = harness.sentEmails.findLast((sent) => sent.to === email);
    const token = message === undefined ? undefined : /#token=([A-Za-z0-9_-]+)/.exec(message.html)?.[1];
    if (token === undefined) throw new Error(`no reset email was sent to ${email}`);
    return token;
  }

  void describe('sign-in', () => {
    void test('a wrong password and an unknown email get the same 401, and each is audited', async () => {
      const user = await userWithPassword();
      const unknownEmail = `nobody-${randomUUID()}@example.com`;

      const wrong = await send('POST', '/auth/login', { body: { email: user.email, password: 'Wrong-password-9!' } });
      const unknown = await send('POST', '/auth/login', { body: { email: unknownEmail, password: PASSWORD } });

      assertReply(wrong, 401, { error: 'Invalid email or password' });
      assertReply(unknown, 401, { error: 'Invalid email or password' });
      const [failed, ...more] = await entries({ userId: user.id }, 'auth.login_failed');
      assert.equal(more.length, 0);
      assert.equal(failed?.meta, null, 'a known account is named by its id, not its email');
      const fingerprint = harness.services.audit.emailFingerprint(unknownEmail);
      const [anonymous] = await harness.prisma.auditLog.findMany({
        where: { action: 'auth.login_failed', meta: { path: ['emailFingerprint'], equals: fingerprint } },
      });
      assert.equal(anonymous?.userId, null);
      assert.deepEqual(anonymous.meta, { emailFingerprint: fingerprint });
    });

    void test('a body that fails validation names each field in a fixed structure', async () => {
      assertReply(await send('POST', '/auth/login', { body: {} }), 400, {
        error: 'Validation failed',
        code: 'validation_failed',
        details: { formErrors: [], fieldErrors: { email: ['Required'], password: ['Required'] } },
      });
      assertReply(
        await send('POST', '/auth/login', { body: { email: 'not-an-email', password: 'x', remember: 'yes' } }),
        400,
        {
          error: 'Validation failed',
          code: 'validation_failed',
          details: {
            formErrors: [],
            fieldErrors: { email: ['Invalid email'], remember: ['Expected boolean, received string'] },
          },
        },
      );
    });
  });

  void describe('password reset and change', () => {
    void test('an unknown, used or expired reset link gets the same 400, and each is audited', async () => {
      const user = await userWithPassword();
      await harness.services.passwordReset.requestReset(user.email, { ip: null, ...silent });
      const token = resetTokenSentTo(user.email);
      assertReply(
        await send('POST', '/auth/password/reset', {
          body: { token, password: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
        }),
        200,
        {
          passwordReset: true,
        },
      );

      const unknownIp = randomClientIp();
      const unknown = await send('POST', '/auth/password/reset', {
        body: { token: 'x'.repeat(43), password: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
        ip: unknownIp,
      });
      const used = await send('POST', '/auth/password/reset', {
        body: { token, password: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
      });

      assertReply(unknown, 400, { error: INVALID_RESET_LINK });
      assertReply(used, 400, { error: INVALID_RESET_LINK });
      const [anonymous] = await entries({ ip: unknownIp }, 'auth.password_reset_failed');
      assert.equal(anonymous?.userId, null);
      assert.equal((await entries({ userId: user.id }, 'auth.password_reset_failed')).length, 1);

      const other = await userWithPassword();
      await harness.services.passwordReset.requestReset(other.email, { ip: null, ...silent });
      await harness.prisma.passwordResetToken.updateMany({
        where: { userId: other.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const expired = await send('POST', '/auth/password/reset', {
        body: { token: resetTokenSentTo(other.email), password: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
      });
      assertReply(expired, 400, { error: INVALID_RESET_LINK });
      assert.equal((await entries({ userId: other.id }, 'auth.password_reset_failed')).length, 1);
      const unchanged = await harness.prisma.user.findUniqueOrThrow({ where: { id: other.id } });
      assert.equal(unchanged.passwordHash, passwordHash);
    });

    void test('a wrong current password names the field, is audited with the workspace, and changes nothing', async () => {
      const user = await userWithPassword();
      const workspace = await createTestWorkspace(harness.prisma);
      const membership = await addMember(harness.prisma, user, workspace, Role.AFFILIATE);
      const issued = await harness.services.sessions.issue(user.id, membership, false, user.securityVersion);

      const reply = await send('POST', '/auth/password/change', {
        bearer: issued.body.accessToken,
        cookie: issued.refreshToken,
        body: { currentPassword: 'Wrong-password-9!', newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
      });

      assertReply(reply, 400, {
        error: 'Current password is incorrect',
        details: { fieldErrors: { currentPassword: ['Current password is incorrect'] } },
      });
      const [failed] = await entries({ userId: user.id }, 'auth.password_change_failed');
      assert.equal(failed?.workspaceId, workspace.id);
      const after = await harness.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      assert.equal(after.passwordHash, passwordHash);
      assert.equal(after.securityVersion, user.securityVersion);
    });

    void test('a password change without the refresh cookie is refused before the password is checked', async () => {
      const user = await userWithPassword();
      const accessToken = await signIn(harness.services, user);

      const reply = await send('POST', '/auth/password/change', {
        bearer: accessToken,
        body: { currentPassword: 'Wrong-password-9!', newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
      });

      assertReply(reply, 401, { error: 'Your session has ended. Sign in again to change your password.' });
      assert.equal((await entries({ userId: user.id }, 'auth.password_change_failed')).length, 0);
    });
  });

  void describe('sessions', () => {
    void test('refresh: no cookie, an unknown cookie and a replayed cookie each get their own 401', async () => {
      const user = await createTestUser(harness.prisma);
      const issued = await harness.services.sessions.issue(user.id, null, false, user.securityVersion);
      assert.equal((await send('POST', '/auth/refresh', { cookie: issued.refreshToken })).status, 200);

      assertReply(await send('POST', '/auth/refresh'), 401, { error: 'No session' });
      assertReply(await send('POST', '/auth/refresh', { cookie: 'x'.repeat(43) }), 401, { error: 'Session expired' });
      assertReply(await send('POST', '/auth/refresh', { cookie: issued.refreshToken }), 401, {
        error: 'Session revoked',
      });
    });

    void test('switching to a workspace the user is not in', async () => {
      const user = await createTestUser(harness.prisma);
      const issued = await harness.services.sessions.issue(user.id, null, false, user.securityVersion);
      const outsider = await createTestWorkspace(harness.prisma);

      const reply = await send('POST', '/auth/session/workspace', {
        bearer: issued.body.accessToken,
        cookie: issued.refreshToken,
        body: { workspaceId: outsider.id },
      });

      assertReply(reply, 403, { error: 'Not a member of that workspace, or it is archived' });
    });
  });

  void describe('access control', () => {
    void test('missing, malformed and wrong-type tokens', async () => {
      const user = await userWithPassword();
      const login = await send('POST', '/auth/login', { body: { email: user.email, password: PASSWORD } });
      assert.equal(login.status, 200);
      const mfaToken: unknown =
        typeof login.body === 'object' && login.body !== null ? Reflect.get(login.body, 'mfaToken') : null;
      if (typeof mfaToken !== 'string') throw new Error('login gave no MFA token');

      assertReply(await send('GET', '/auth/me/access'), 401, { error: 'Missing bearer token' });
      assertReply(await send('GET', '/auth/me/access', { bearer: 'not-a-jwt' }), 401, {
        error: 'Invalid or expired token',
      });
      assertReply(await send('GET', '/auth/me/access', { bearer: mfaToken }), 401, { error: 'Invalid token type' });
    });

    void test('workspace routes: not a member, missing permission, archived, bad id, admin only', async () => {
      const workspace = await createTestWorkspace(harness.prisma);
      const affiliate = await createTestUser(harness.prisma);
      const affiliateToken = await signIn(
        harness.services,
        affiliate,
        await addMember(harness.prisma, affiliate, workspace, Role.AFFILIATE),
      );
      const outsiderToken = await signIn(harness.services, await createTestUser(harness.prisma));
      const archived = await createTestWorkspace(harness.prisma, true);
      await addMember(harness.prisma, affiliate, archived, Role.AFFILIATE);
      const adminToken = await signIn(harness.services, await createTestUser(harness.prisma, true));

      assertReply(await send('GET', `/auth/workspaces/${workspace.id}/settings`, { bearer: outsiderToken }), 403, {
        error: 'You do not have access to this workspace',
      });
      assertReply(await send('GET', `/auth/workspaces/${workspace.id}/members`, { bearer: affiliateToken }), 403, {
        error: 'You do not have permission to do this in this workspace',
      });
      assertReply(await send('GET', `/auth/workspaces/${archived.id}/settings`, { bearer: affiliateToken }), 409, {
        error: 'This workspace is archived.',
      });
      assertReply(await send('GET', '/auth/workspaces/not-a-uuid/settings', { bearer: affiliateToken }), 400, {
        error: 'Invalid workspace id',
      });
      assertReply(await send('GET', '/auth/admin/workspaces', { bearer: affiliateToken }), 403, {
        error: 'This action is reserved for platform administrators',
      });
      assertReply(await send('GET', `/auth/workspaces/${randomUUID()}/settings`, { bearer: adminToken }), 404, {
        error: 'Workspace not found',
      });
    });
  });
});
