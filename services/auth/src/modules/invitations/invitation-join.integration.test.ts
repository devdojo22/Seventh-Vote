import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Role, type User, type Workspace } from '@prisma/client';
import { pino } from 'pino';
import { randomToken, sha256 } from '../../shared/utils/hashing.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  invitationTokenSentTo,
  randomClientIp,
  signIn,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';

const context = { ip: '203.0.113.30', log: pino({ level: 'silent' }) };
const PASSWORD = 'Original-password-1!';
const INVALID_INVITATION = 'This invitation link is invalid or has expired. Ask for a new invitation.';
const EMAIL_MISMATCH = 'This invitation was sent to a different email address.';
const ACCOUNT_EXISTS = 'An account already exists for this email address. Sign in to accept the invitation.';
const SUPER_ADMIN_NO_WORKSPACE_ROLE =
  'Platform administrator accounts cannot hold a workspace role. Use a separate account for workspace work.';
const DAY_MS = 24 * 60 * 60 * 1000;

interface Reply {
  status: number;
  body: unknown;
}

void describe('accepting an invitation over HTTP', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;

  before(async () => {
    harness = await startTestHarness();
  });

  after(async () => {
    await harness.close();
  });

  async function send(path: string, body: unknown, options: { bearer?: string; ip?: string } = {}): Promise<Reply> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-forwarded-for': options.ip ?? randomClientIp(),
    };
    if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
    const response = await fetch(`${harness.baseUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
  }

  function assertReply(reply: Reply, status: number, body: unknown): void {
    assert.equal(reply.status, status, `expected ${String(status)}: ${JSON.stringify(reply.body)}`);
    assert.deepEqual(reply.body, body);
  }

  async function workspaceWithPrincipal(): Promise<{ workspace: Workspace; principal: User }> {
    const workspace = await createTestWorkspace(harness.prisma);
    const principal = await createTestUser(harness.prisma);
    await addMember(harness.prisma, principal, workspace, Role.PRINCIPAL);
    return { workspace, principal };
  }

  async function invite(
    workspace: Workspace,
    principal: User,
    email: string,
    grants = { canEditDossiers: false, canApproveDossiers: false },
  ): Promise<string> {
    await harness.services.workspaces.inviteAffiliate(principal.id, workspace.id, { email, ...grants }, context);
    return invitationTokenSentTo(harness, email);
  }

  function invitationOf(token: string) {
    return harness.prisma.invitation.findUniqueOrThrow({ where: { tokenHash: sha256(token) } });
  }

  function membershipOf(user: User, workspace: Workspace) {
    return harness.prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: user.id, workspaceId: workspace.id } },
    });
  }

  function acceptFailures(where: { userId?: string | null; workspaceId?: string; ip?: string }) {
    return harness.prisma.auditLog.findMany({
      where: { ...where, action: 'invitation.accept_failed' },
      orderBy: { createdAt: 'asc' },
    });
  }

  function join(token: string, bearer: string, ip?: string): Promise<Reply> {
    return send('/auth/invitations/join', { token }, { bearer, ...(ip === undefined ? {} : { ip }) });
  }

  void describe('joining with the signed-in account', () => {
    void test('the invitee joins: 200, the membership has the invited rights, and the link is used up', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const invitee = await createTestUser(harness.prisma);
      const token = await invite(workspace, principal, invitee.email, {
        canEditDossiers: true,
        canApproveDossiers: false,
      });
      const ip = randomClientIp();

      const reply = await join(token, await signIn(harness.services, invitee), ip);

      assertReply(reply, 200, { accepted: true, workspaceId: workspace.id });
      const membership = await membershipOf(invitee, workspace);
      assert.equal(membership?.role, Role.AFFILIATE);
      assert.equal(membership.canEditDossiers, true);
      assert.equal(membership.canApproveDossiers, false);
      const invitation = await invitationOf(token);
      assert.notEqual(invitation.acceptedAt, null);
      const [accepted] = await harness.prisma.auditLog.findMany({
        where: { workspaceId: workspace.id, action: 'invitation.accepted' },
      });
      assert.equal(accepted?.userId, invitee.id);
      assert.equal(accepted.ip, ip);
      assert.deepEqual(accepted.meta, { invitationId: invitation.id, role: Role.AFFILIATE, newAccount: false });

      assertReply(await join(token, await signIn(harness.services, invitee)), 400, { error: INVALID_INVITATION });
    });

    void test('joining needs a session, and a malformed token is refused before any lookup', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const invitee = await createTestUser(harness.prisma);
      const token = await invite(workspace, principal, invitee.email);

      assertReply(await send('/auth/invitations/join', { token }), 401, { error: 'Missing bearer token' });
      assertReply(await join('too-short', await signIn(harness.services, invitee)), 400, {
        error: 'Validation failed',
        code: 'validation_failed',
        details: { formErrors: [], fieldErrors: { token: ['Invalid'] } },
      });
      assert.equal((await invitationOf(token)).acceptedAt, null, 'the link is still usable');
      assert.equal((await acceptFailures({ userId: invitee.id })).length, 0, 'nothing was looked up');
    });

    void test('a link sent to another address is refused with 403, audited, and still works for its owner', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const invitee = await createTestUser(harness.prisma);
      const someoneElse = await createTestUser(harness.prisma);
      const token = await invite(workspace, principal, invitee.email);

      assertReply(await join(token, await signIn(harness.services, someoneElse)), 403, { error: EMAIL_MISMATCH });

      const invitation = await invitationOf(token);
      assert.equal(invitation.acceptedAt, null);
      assert.equal(await membershipOf(someoneElse, workspace), null);
      const [failed, ...more] = await acceptFailures({ userId: someoneElse.id });
      assert.equal(more.length, 0);
      assert.equal(failed?.workspaceId, workspace.id);
      assert.deepEqual(failed.meta, { invitationId: invitation.id, reason: 'email-mismatch' });

      assertReply(await join(token, await signIn(harness.services, invitee)), 200, {
        accepted: true,
        workspaceId: workspace.id,
      });
    });

    void test('an unusable link gets the same 400 and is audited: unknown, withdrawn, expired, unsent, used, archived', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const invitee = await createTestUser(harness.prisma);
      const bearer = await signIn(harness.services, invitee);
      const links: Record<string, string> = {};

      links['unknown'] = randomToken();

      links['withdrawn'] = await invite(workspace, principal, invitee.email);
      await harness.services.invitations.revoke(
        principal.id,
        workspace.id,
        (await invitationOf(links['withdrawn'])).id,
        [Role.AFFILIATE],
        context,
      );

      links['expired'] = await invite(workspace, principal, invitee.email);
      await harness.prisma.invitation.update({
        where: { tokenHash: sha256(links['expired']) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      links['unsent'] = randomToken();
      await harness.prisma.invitation.create({
        data: {
          workspaceId: workspace.id,
          email: invitee.email,
          role: Role.AFFILIATE,
          canEditDossiers: false,
          canApproveDossiers: false,
          tokenHash: sha256(links['unsent']),
          invitedById: principal.id,
          expiresAt: new Date(Date.now() + DAY_MS),
          sentAt: null,
        },
      });

      const elsewhere = await workspaceWithPrincipal();
      const elsewhereInvitee = await createTestUser(harness.prisma);
      links['used'] = await invite(elsewhere.workspace, elsewhere.principal, elsewhereInvitee.email);
      assert.equal((await join(links['used'], await signIn(harness.services, elsewhereInvitee))).status, 200);

      const archived = await workspaceWithPrincipal();
      links['archived'] = await invite(archived.workspace, archived.principal, invitee.email);
      await harness.prisma.workspace.update({ where: { id: archived.workspace.id }, data: { archivedAt: new Date() } });

      for (const [kind, token] of Object.entries(links)) {
        const reply = await join(token, bearer);
        assert.equal(reply.status, 400, `${kind}: ${JSON.stringify(reply.body)}`);
        assert.deepEqual(reply.body, { error: INVALID_INVITATION }, kind);
      }

      const failures = await acceptFailures({ userId: invitee.id });
      assert.equal(failures.length, Object.keys(links).length, 'one entry per refused link');
      for (const failed of failures) {
        assert.equal(failed.workspaceId, null, 'an unusable link names no workspace');
        assert.deepEqual(failed.meta, { reason: 'invalid' });
      }
      assert.equal(await membershipOf(invitee, workspace), null);
      assert.equal(await membershipOf(invitee, archived.workspace), null);
    });

    void test('a platform administrator cannot take a workspace role through an invitation', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const invitee = await createTestUser(harness.prisma);
      const token = await invite(workspace, principal, invitee.email);
      const admin = await harness.prisma.user.update({ where: { id: invitee.id }, data: { isSuperAdmin: true } });

      assertReply(await join(token, await signIn(harness.services, admin)), 409, {
        error: SUPER_ADMIN_NO_WORKSPACE_ROLE,
      });

      const invitation = await invitationOf(token);
      assert.equal(invitation.acceptedAt, null);
      assert.equal(await membershipOf(admin, workspace), null);
      const [failed, ...more] = await acceptFailures({ workspaceId: workspace.id });
      assert.equal(more.length, 0);
      assert.equal(failed?.userId, null);
      assert.deepEqual(failed.meta, { invitationId: invitation.id, reason: 'super-admin' });
    });

    void test('with no free seat the join is refused with the seat code, and the link stays usable', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const invitee = await createTestUser(harness.prisma);
      const token = await invite(workspace, principal, invitee.email);
      await harness.prisma.workspace.update({ where: { id: workspace.id }, data: { seatLimit: 0 } });

      assertReply(await join(token, await signIn(harness.services, invitee)), 409, {
        error:
          'This workspace has no free Affiliate seat right now, so the invitation cannot be accepted yet. Ask the workspace Principal to free a seat, then open the link again.',
        code: 'affiliate_seat_limit_reached',
      });
      assert.equal((await invitationOf(token)).acceptedAt, null);
      assert.equal(await membershipOf(invitee, workspace), null);
    });
  });

  void describe('creating an account with the invitation', () => {
    function acceptBody(token: string) {
      return { token, firstName: 'New', lastName: 'Member', password: PASSWORD, confirmPassword: PASSWORD };
    }

    void test('an invitation to an address that already has an account creates no second one', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const existing = await createTestUser(harness.prisma);
      const token = await invite(workspace, principal, existing.email);

      assertReply(await send('/auth/invitations/accept', acceptBody(token)), 409, {
        error: ACCOUNT_EXISTS,
        code: 'account_exists',
      });

      assert.equal(await harness.prisma.user.count({ where: { email: existing.email } }), 1);
      assert.equal((await invitationOf(token)).acceptedAt, null, 'the link still works for joining');
      assertReply(await join(token, await signIn(harness.services, existing)), 200, {
        accepted: true,
        workspaceId: workspace.id,
      });
    });

    void test('an unusable link is refused, and the refusal is audited without a user', async () => {
      const ip = randomClientIp();

      assertReply(await send('/auth/invitations/accept', acceptBody(randomToken()), { ip }), 400, {
        error: INVALID_INVITATION,
      });

      const [failed] = await acceptFailures({ ip });
      assert.equal(failed?.userId, null);
      assert.deepEqual(failed.meta, { reason: 'invalid' });
    });
  });

  void describe('previewing an invitation', () => {
    void test('a usable link shows what it is for; an unusable one gets the same 400 as accepting', async () => {
      const { workspace, principal } = await workspaceWithPrincipal();
      const newcomer = `newcomer-${randomUUID()}@example.com`;
      const token = await invite(workspace, principal, newcomer);
      const invitation = await invitationOf(token);

      assertReply(await send('/auth/invitations/inspect', { token }), 200, {
        workspaceName: workspace.name,
        email: newcomer,
        role: Role.AFFILIATE,
        accountExists: false,
        expiresAt: invitation.expiresAt.toISOString(),
      });
      assertReply(await send('/auth/invitations/inspect', { token: randomToken() }), 400, {
        error: INVALID_INVITATION,
      });
      assert.equal((await invitationOf(token)).acceptedAt, null, 'previewing uses nothing up');
    });
  });
});
