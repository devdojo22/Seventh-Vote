import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Role, type User } from '@prisma/client';
import { pino } from 'pino';
import { HttpError } from '../../shared/errors/http-error.js';
import type { RequestContext } from '../audit/audit.service.js';
import type { AuditAction } from '../audit/audit.types.js';
import { OTP_LENGTH } from '../mfa/email-otp.service.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  skipWithoutDatabase,
  startTestHarness,
  withFailingAuditForUser,
  type TestHarness,
} from '../../testing/integration.js';
import { PasswordHasher } from './password-hasher.js';

const PASSWORD = 'Original-password-1!';
const NEW_PASSWORD = 'Replacement-password-2!';
const context: RequestContext = { ip: '203.0.113.7', log: pino({ level: 'silent' }) };

void describe('account events store their audit entry with the action', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let passwordHash: string;

  before(async () => {
    harness = await startTestHarness();
    passwordHash = await new PasswordHasher().hash(PASSWORD);
  });

  after(async () => {
    await harness.close();
  });

  function entries(userId: string, action: AuditAction) {
    return harness.prisma.auditLog.findMany({ where: { userId, action }, orderBy: { createdAt: 'asc' } });
  }

  async function userWithPassword(verified = true): Promise<User> {
    const user = await createTestUser(harness.prisma);
    return harness.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, emailVerifiedAt: verified ? user.emailVerifiedAt : null },
    });
  }

  function freshUser(id: string): Promise<User> {
    return harness.prisma.user.findUniqueOrThrow({ where: { id } });
  }

  function liveTokens(userId: string) {
    return harness.prisma.refreshToken.findMany({ where: { userId, revokedAt: null } });
  }

  /** A signed-in session, as a completed sign-in leaves it: its access claims and refresh token. */
  async function session(user: User, workspaceId: string | null = null) {
    const membership =
      workspaceId === null
        ? null
        : await harness.prisma.membership.findUniqueOrThrow({
            where: { userId_workspaceId: { userId: user.id, workspaceId } },
          });
    const issued = await harness.services.sessions.issue(user.id, membership, false, user.securityVersion);
    return { claims: harness.services.tokens.verifyAccessToken(issued.body.accessToken), refreshToken: issued.refreshToken };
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

  async function mfaClaims(user: User) {
    const challenge = await harness.services.authentication.login(
      { email: user.email, password: PASSWORD, remember: false },
      context,
    );
    return harness.services.tokens.verifyMfaToken(challenge.mfaToken);
  }

  void test('changing a password stores one entry with it', async () => {
    const user = await userWithPassword();
    const { claims, refreshToken } = await session(user);

    await harness.services.passwordReset.changePassword(claims, user, PASSWORD, NEW_PASSWORD, refreshToken, context);

    const [changed, ...more] = await entries(user.id, 'auth.password_changed');
    assert.equal(more.length, 0);
    assert.equal(changed?.ip, context.ip);
    assert.notEqual((await freshUser(user.id)).passwordHash, passwordHash);
  });

  void test('a password change whose entry cannot be stored is rolled back', async () => {
    const user = await userWithPassword();
    const { claims, refreshToken } = await session(user);

    await withFailingAuditForUser(harness.prisma, user.id, async () => {
      await assert.rejects(
        harness.services.passwordReset.changePassword(claims, user, PASSWORD, NEW_PASSWORD, refreshToken, context),
      );
    });

    const after = await freshUser(user.id);
    assert.equal(after.passwordHash, passwordHash, 'the old password still works');
    assert.equal(after.securityVersion, user.securityVersion, 'no session was ended');
    assert.equal((await liveTokens(user.id)).length, 1, 'the session continues');
    assert.equal((await entries(user.id, 'auth.password_changed')).length, 0);
  });

  void test('a reset request and the reset each store one entry with their change', async () => {
    const user = await userWithPassword();

    await harness.services.passwordReset.requestReset(user.email, context);
    await harness.services.passwordReset.resetPassword(lastResetTokenSentTo(user.email), NEW_PASSWORD, context);

    assert.equal((await entries(user.id, 'auth.password_reset_requested')).length, 1);
    const [reset] = await entries(user.id, 'auth.password_reset');
    assert.equal(reset?.ip, context.ip);
    assert.notEqual((await freshUser(user.id)).passwordHash, passwordHash);
  });

  void test('a reset request whose entry cannot be stored creates no link and sends no email', async () => {
    const user = await userWithPassword();
    const emailsBefore = harness.sentEmails.length;

    await withFailingAuditForUser(harness.prisma, user.id, async () => {
      await assert.rejects(harness.services.passwordReset.requestReset(user.email, context));
    });

    assert.equal(await harness.prisma.passwordResetToken.count({ where: { userId: user.id } }), 0);
    assert.equal(harness.sentEmails.length, emailsBefore);
  });

  void test('a reset whose entry cannot be stored is rolled back, and the link still works', async () => {
    const user = await userWithPassword();
    await harness.services.passwordReset.requestReset(user.email, context);
    const token = lastResetTokenSentTo(user.email);

    await withFailingAuditForUser(harness.prisma, user.id, async () => {
      await assert.rejects(harness.services.passwordReset.resetPassword(token, NEW_PASSWORD, context));
    });

    assert.equal((await freshUser(user.id)).passwordHash, passwordHash);
    const [stored] = await harness.prisma.passwordResetToken.findMany({ where: { userId: user.id } });
    assert.equal(stored?.usedAt, null, 'the link was not used up');
    assert.equal((await entries(user.id, 'auth.password_reset')).length, 0);

    await harness.services.passwordReset.resetPassword(token, NEW_PASSWORD, context);
    assert.notEqual((await freshUser(user.id)).passwordHash, passwordHash);
  });

  void test('a first sign-in stores the login and the email verification with the session', async () => {
    const user = await userWithPassword(false);
    const workspace = await createTestWorkspace(harness.prisma);
    await addMember(harness.prisma, user, workspace, Role.AFFILIATE);
    const claims = await mfaClaims(user);

    const issued = await harness.services.authentication.verifyCode(claims, lastCodeSentTo(user.email), context);

    assert.equal(issued.body.workspaceId, workspace.id);
    assert.notEqual((await freshUser(user.id)).emailVerifiedAt, null);
    const [login] = await entries(user.id, 'auth.login');
    assert.equal(login?.workspaceId, workspace.id);
    assert.equal(login.ip, context.ip);
    assert.equal((await entries(user.id, 'auth.email_verified')).length, 1);
    assert.equal((await liveTokens(user.id)).length, 1);
  });

  void test('a later sign-in stores no second email verification', async () => {
    const user = await userWithPassword(true);
    const claims = await mfaClaims(user);

    await harness.services.authentication.verifyCode(claims, lastCodeSentTo(user.email), context);

    assert.equal((await entries(user.id, 'auth.login')).length, 1);
    assert.equal((await entries(user.id, 'auth.email_verified')).length, 0);
  });

  void test('a sign-in whose entry cannot be stored gives no session and verifies nothing', async () => {
    const user = await userWithPassword(false);
    const claims = await mfaClaims(user);
    const code = lastCodeSentTo(user.email);

    await withFailingAuditForUser(harness.prisma, user.id, async () => {
      await assert.rejects(harness.services.authentication.verifyCode(claims, code, context));
    });

    assert.equal((await freshUser(user.id)).emailVerifiedAt, null);
    assert.equal((await liveTokens(user.id)).length, 0);
    assert.equal((await entries(user.id, 'auth.login')).length, 0);
  });

  void test('a workspace switch stores one entry with the new session', async () => {
    const user = await createTestUser(harness.prisma);
    const [from, to] = [await createTestWorkspace(harness.prisma), await createTestWorkspace(harness.prisma)];
    await addMember(harness.prisma, user, from, Role.AFFILIATE);
    await addMember(harness.prisma, user, to, Role.AFFILIATE);
    const { refreshToken } = await session(user, from.id);

    const issued = await harness.services.sessions.switchWorkspace(user.id, from.id, to.id, refreshToken, context);

    assert.equal(issued.body.workspaceId, to.id);
    const live = await liveTokens(user.id);
    assert.deepEqual(
      live.map((t) => t.workspaceId),
      [to.id],
      'the old token is replaced by one for the new workspace',
    );
    const [switched] = await entries(user.id, 'auth.workspace_switched');
    assert.equal(switched?.workspaceId, to.id);
    assert.deepEqual(switched.meta, { fromWorkspaceId: from.id, toWorkspaceId: to.id });
  });

  void test('a workspace switch whose entry cannot be stored keeps the old session', async () => {
    const user = await createTestUser(harness.prisma);
    const [from, to] = [await createTestWorkspace(harness.prisma), await createTestWorkspace(harness.prisma)];
    await addMember(harness.prisma, user, from, Role.AFFILIATE);
    await addMember(harness.prisma, user, to, Role.AFFILIATE);
    const { refreshToken } = await session(user, from.id);

    await withFailingAuditForUser(harness.prisma, user.id, async () => {
      await assert.rejects(harness.services.sessions.switchWorkspace(user.id, from.id, to.id, refreshToken, context));
    });

    const live = await liveTokens(user.id);
    assert.deepEqual(
      live.map((t) => t.workspaceId),
      [from.id],
      'still signed in, in the old workspace',
    );
    assert.equal((await entries(user.id, 'auth.workspace_switched')).length, 0);
  });

  void test('signing out stores one entry', async () => {
    const user = await createTestUser(harness.prisma);
    const { refreshToken } = await session(user);

    await harness.services.sessions.logout(refreshToken, context);

    assert.equal((await liveTokens(user.id)).length, 0);
    assert.equal((await entries(user.id, 'auth.logout')).length, 1);
  });

  void test('signing out ends the session even when its entry cannot be stored', async () => {
    const user = await createTestUser(harness.prisma);
    const { refreshToken } = await session(user);

    await withFailingAuditForUser(harness.prisma, user.id, async () => {
      await harness.services.sessions.logout(refreshToken, context);
    });

    assert.equal((await liveTokens(user.id)).length, 0, 'the session is ended');
    assert.equal((await entries(user.id, 'auth.logout')).length, 0);
  });

  void test('a reused refresh token ends every session even when its entry cannot be stored', async () => {
    const user = await createTestUser(harness.prisma);
    const { refreshToken } = await session(user);
    await harness.services.sessions.refresh(refreshToken, context);
    await session(user);

    await withFailingAuditForUser(harness.prisma, user.id, async () => {
      await assert.rejects(harness.services.sessions.refresh(refreshToken, context), (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.status, 401, 'the caller is told the session was revoked, not a server error');
        return true;
      });
    });

    assert.equal((await liveTokens(user.id)).length, 0, 'every session is ended');
    assert.equal((await freshUser(user.id)).securityVersion, user.securityVersion + 1);
    assert.equal((await entries(user.id, 'auth.refresh_reuse')).length, 0);
  });
});
