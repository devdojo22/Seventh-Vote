import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Role, type User, type Workspace } from '@prisma/client';
import { pino } from 'pino';
import type { RequestContext } from '../audit/audit.service.js';
import { HttpError } from '../../shared/errors/http-error.js';
import {
  addMember,
  callApi,
  createTestUser,
  createTestWorkspace,
  invitationTokenSentTo,
  signIn,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';

/**
 * The Affiliate seat limit: set per workspace by a Super Admin, and enforced wherever an Affiliate seat is taken
 * (sending an invitation, accepting one, keeping a previous Principal as an Affiliate). Acceptance goes through
 * the service rather than HTTP, so repeated runs don't use up the per-IP invitation rate limit.
 */
void describe('Affiliate seat limit (database)', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let superAdminToken: string;
  const context: RequestContext = { ip: null, log: pino({ level: 'silent' }) };
  const password = 'a-long-test-passphrase-42';

  before(async () => {
    harness = await startTestHarness();
    superAdminToken = await signIn(harness.services, await createTestUser(harness.prisma, true));
  });

  after(async () => {
    await harness.close();
  });

  async function workspaceWithPrincipal() {
    const workspace = await createTestWorkspace(harness.prisma);
    const principal = await createTestUser(harness.prisma);
    const membership = await addMember(harness.prisma, principal, workspace, Role.PRINCIPAL);
    return { workspace, principal, principalToken: await signIn(harness.services, principal, membership) };
  }

  function newEmail(): string {
    return `seat-${randomUUID()}@example.com`;
  }

  function setSeatLimit(workspace: Workspace, seatLimit: unknown, token = superAdminToken): Promise<Response> {
    return callApi(harness, 'PUT', `/auth/admin/workspaces/${workspace.id}/seat-limit`, token, { seatLimit });
  }

  function inviteAffiliate(workspace: Workspace, principalToken: string, email: string): Promise<Response> {
    return callApi(harness, 'POST', `/auth/workspaces/${workspace.id}/invitations`, principalToken, { email });
  }

  /** A JSON object body, as plain fields. */
  async function fieldsOf(value: unknown): Promise<Record<string, unknown>> {
    const body: unknown = value instanceof Response ? await value.json() : value;
    assert.ok(typeof body === 'object' && body !== null && !Array.isArray(body), 'expected a JSON object');
    return Object.fromEntries(Object.entries(body));
  }

  async function seats(workspace: Workspace, principalToken: string): Promise<Record<string, unknown>> {
    const response = await callApi(harness, 'GET', `/auth/workspaces/${workspace.id}/members`, principalToken);
    assert.equal(response.status, 200);
    return fieldsOf((await fieldsOf(response))['affiliateSeats']);
  }

  async function codeOf(response: Response): Promise<unknown> {
    return (await fieldsOf(response))['code'];
  }

  function affiliateCount(workspace: Workspace): Promise<number> {
    return harness.prisma.membership.count({ where: { workspaceId: workspace.id, role: Role.AFFILIATE } });
  }

  async function addAffiliates(workspace: Workspace, count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await addMember(harness.prisma, await createTestUser(harness.prisma), workspace, Role.AFFILIATE);
    }
  }

  function isSeatLimitError(error: unknown): boolean {
    return error instanceof HttpError && error.status === 409 && error.code === 'affiliate_seat_limit_reached';
  }

  void test('with no limit set, a workspace takes any number of Affiliate invitations', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    assert.equal(workspace.seatLimit, null);
    for (let i = 0; i < 4; i += 1) {
      assert.equal((await inviteAffiliate(workspace, principalToken, newEmail())).status, 201);
    }
    const usage = await seats(workspace, principalToken);
    assert.equal(usage['seatLimit'], null);
    assert.equal(usage['seatsUsed'], 4);
    assert.equal(usage['seatsAvailable'], null);
  });

  void test('each workspace keeps its own limit, and only a Super Admin can set it', async () => {
    const first = await workspaceWithPrincipal();
    const second = await workspaceWithPrincipal();

    assert.equal((await setSeatLimit(first.workspace, 1)).status, 200);
    assert.equal((await setSeatLimit(second.workspace, 3)).status, 200);
    assert.equal((await setSeatLimit(first.workspace, 9, first.principalToken)).status, 403);

    const stored = await harness.prisma.workspace.findMany({
      where: { id: { in: [first.workspace.id, second.workspace.id] } },
      select: { id: true, seatLimit: true },
    });
    assert.deepEqual(new Map(stored.map(({ id, seatLimit }) => [id, seatLimit])), new Map([
      [first.workspace.id, 1],
      [second.workspace.id, 3],
    ]));

    // Filling the first workspace's only seat leaves the second workspace's seats alone.
    assert.equal((await inviteAffiliate(first.workspace, first.principalToken, newEmail())).status, 201);
    assert.equal((await inviteAffiliate(first.workspace, first.principalToken, newEmail())).status, 409);
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await inviteAffiliate(second.workspace, second.principalToken, newEmail())).status, 201);
    }
    assert.equal((await inviteAffiliate(second.workspace, second.principalToken, newEmail())).status, 409);
  });

  void test('a limit change is audited once, naming the old and new limit', async () => {
    const { workspace } = await workspaceWithPrincipal();
    assert.equal((await setSeatLimit(workspace, 2)).status, 200);
    assert.equal((await setSeatLimit(workspace, 2)).status, 200);
    assert.equal((await setSeatLimit(workspace, null)).status, 200);
    const entries = await harness.prisma.auditLog.findMany({
      where: { workspaceId: workspace.id, action: 'workspace.seat_limit_updated' },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      entries.map(({ meta }) => meta),
      [
        { previousSeatLimit: null, newSeatLimit: 2 },
        { previousSeatLimit: 2, newSeatLimit: null },
      ],
    );
  });

  void test('a limit must be a whole number from 0 to 500, or null for unlimited', async () => {
    const { workspace } = await workspaceWithPrincipal();
    for (const invalid of [-1, 501, 1.5, '3', undefined]) {
      assert.equal((await setSeatLimit(workspace, invalid)).status, 400, `seatLimit ${String(invalid)}`);
    }
    assert.equal((await setSeatLimit(workspace, 0)).status, 200);
    assert.equal((await setSeatLimit(workspace, 500)).status, 200);
    assert.equal((await setSeatLimit(workspace, null)).status, 200);
  });

  void test('active Affiliates and pending invitations together fill the seats', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    await addAffiliates(workspace, 1);
    assert.equal((await setSeatLimit(workspace, 2)).status, 200);

    assert.equal((await inviteAffiliate(workspace, principalToken, newEmail())).status, 201);
    const refusedEmail = newEmail();
    const refused = await inviteAffiliate(workspace, principalToken, refusedEmail);
    assert.equal(refused.status, 409);
    assert.equal(await codeOf(refused), 'affiliate_seat_limit_reached');
    assert.equal(await harness.prisma.invitation.count({ where: { workspaceId: workspace.id, email: refusedEmail } }), 0);
    assert.equal(harness.sentEmails.some(({ to }) => to === refusedEmail), false);

    const usage = await seats(workspace, principalToken);
    assert.deepEqual(
      { ...usage },
      {
        seatLimit: 2,
        seatsUsed: 2,
        seatsAvailable: 0,
        isOverLimit: false,
        activeAffiliates: 1,
        pendingInvitations: 1,
      },
    );
  });

  void test('inviting the same person again replaces their invitation without a second seat', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    assert.equal((await setSeatLimit(workspace, 1)).status, 200);
    const email = newEmail();
    assert.equal((await inviteAffiliate(workspace, principalToken, email)).status, 201);
    assert.equal((await inviteAffiliate(workspace, principalToken, email)).status, 201);
    assert.equal((await seats(workspace, principalToken))['seatsUsed'], 1);
    assert.equal((await inviteAffiliate(workspace, principalToken, newEmail())).status, 409);
  });

  void test('revoking a pending invitation frees its seat', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    assert.equal((await setSeatLimit(workspace, 1)).status, 200);
    const first = newEmail();
    assert.equal((await inviteAffiliate(workspace, principalToken, first)).status, 201);
    const second = newEmail();
    assert.equal((await inviteAffiliate(workspace, principalToken, second)).status, 409);

    const invitation = await harness.prisma.invitation.findFirstOrThrow({
      where: { workspaceId: workspace.id, email: first },
    });
    const revoked = await callApi(
      harness,
      'DELETE',
      `/auth/workspaces/${workspace.id}/invitations/${invitation.id}`,
      principalToken,
    );
    assert.equal(revoked.status, 204);
    assert.equal((await inviteAffiliate(workspace, principalToken, second)).status, 201);
  });

  void test('lowering the limit below current use removes no one but blocks new invitations', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    await addAffiliates(workspace, 2);
    const lowered = await setSeatLimit(workspace, 1);
    assert.equal(lowered.status, 200);
    const usage = await fieldsOf(lowered);
    assert.equal(usage['seatsUsed'], 2);
    assert.equal(usage['seatsAvailable'], 0);
    assert.equal(usage['isOverLimit'], true);
    assert.equal(await affiliateCount(workspace), 2);
    assert.equal((await inviteAffiliate(workspace, principalToken, newEmail())).status, 409);
  });

  void test('an invitation whose seat is gone cannot be accepted until a seat is free, and is not used up', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    assert.equal((await setSeatLimit(workspace, 1)).status, 200);
    const email = newEmail();
    assert.equal((await inviteAffiliate(workspace, principalToken, email)).status, 201);
    const token = invitationTokenSentTo(harness, email);
    assert.equal((await setSeatLimit(workspace, 0)).status, 200);

    await assert.rejects(
      harness.services.invitations.acceptWithNewAccount({ token, firstName: 'New', lastName: 'Affiliate', password }, context),
      isSeatLimitError,
    );
    assert.equal(await harness.prisma.user.count({ where: { email } }), 0);
    assert.equal(await affiliateCount(workspace), 0);
    const pending = await harness.prisma.invitation.findFirstOrThrow({ where: { workspaceId: workspace.id, email } });
    assert.equal(pending.acceptedAt, null);
    assert.equal(pending.revokedAt, null);
    const failures = await harness.prisma.auditLog.findMany({
      where: { workspaceId: workspace.id, action: 'invitation.accept_failed' },
    });
    assert.deepEqual(
      failures.map(({ meta }) => meta),
      [{ invitationId: pending.id, reason: 'seat-limit' }],
    );

    assert.equal((await setSeatLimit(workspace, 1)).status, 200);
    const accepted = await harness.services.invitations.acceptWithNewAccount(
      { token, firstName: 'New', lastName: 'Affiliate', password },
      context,
    );
    assert.equal(accepted.workspaceId, workspace.id);
    assert.equal(await affiliateCount(workspace), 1);
  });

  void test('an existing account joining by invitation is held to the limit too', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    const user: User = await createTestUser(harness.prisma);
    assert.equal((await setSeatLimit(workspace, 1)).status, 200);
    assert.equal((await inviteAffiliate(workspace, principalToken, user.email)).status, 201);
    const token = invitationTokenSentTo(harness, user.email);
    await addAffiliates(workspace, 1);

    await assert.rejects(harness.services.invitations.join(user, token, context), isSeatLimitError);
    assert.equal(await harness.prisma.membership.count({ where: { userId: user.id, workspaceId: workspace.id } }), 0);

    assert.equal((await setSeatLimit(workspace, 2)).status, 200);
    assert.equal((await harness.services.invitations.join(user, token, context)).workspaceId, workspace.id);
    assert.equal(await affiliateCount(workspace), 2);
  });

  void test('keeping the current Principal as an Affiliate needs a free seat', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    assert.equal((await setSeatLimit(workspace, 0)).status, 200);
    const designate = (email: string, previousPrincipal: string) =>
      callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/principal`, superAdminToken, {
        email,
        previousPrincipal,
      });

    const kept = await designate(newEmail(), 'KEEP_AS_AFFILIATE');
    assert.equal(kept.status, 409);
    assert.equal(await codeOf(kept), 'affiliate_seat_limit_reached');
    assert.equal((await designate(newEmail(), 'REMOVE')).status, 202);

    // A seat that was free when the invitation went out has to be free again when it is accepted.
    assert.equal((await setSeatLimit(workspace, 1)).status, 200);
    const email = newEmail();
    assert.equal((await designate(email, 'KEEP_AS_AFFILIATE')).status, 202);
    const token = invitationTokenSentTo(harness, email);
    await addAffiliates(workspace, 1);
    await assert.rejects(
      harness.services.invitations.acceptWithNewAccount({ token, firstName: 'New', lastName: 'Principal', password }, context),
      isSeatLimitError,
    );
    const principals = await harness.prisma.membership.findMany({
      where: { workspaceId: workspace.id, role: Role.PRINCIPAL },
    });
    assert.deepEqual(
      principals.map(({ userId }) => userId),
      [principal.id],
    );
  });

  void test('handing the Principal role to an Affiliate while keeping the old Principal needs no extra seat', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const affiliate = await createTestUser(harness.prisma);
    await addMember(harness.prisma, affiliate, workspace, Role.AFFILIATE);
    assert.equal((await setSeatLimit(workspace, 1)).status, 200);

    const transferred = await callApi(
      harness,
      'POST',
      `/auth/admin/workspaces/${workspace.id}/principal`,
      superAdminToken,
      { email: affiliate.email, previousPrincipal: 'KEEP_AS_AFFILIATE' },
    );
    assert.equal(transferred.status, 200);
    const roles = await harness.prisma.membership.findMany({
      where: { workspaceId: workspace.id },
      select: { userId: true, role: true },
    });
    assert.deepEqual(
      new Map(roles.map(({ userId, role }) => [userId, role])),
      new Map([
        [affiliate.id, Role.PRINCIPAL],
        [principal.id, Role.AFFILIATE],
      ]),
    );
    assert.equal(await affiliateCount(workspace), 1);
  });

  void test('invitations sent at the same moment cannot overbook the last seat', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    assert.equal((await setSeatLimit(workspace, 1)).status, 200);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => inviteAffiliate(workspace, principalToken, newEmail())),
    );
    assert.deepEqual(
      responses.map(({ status }) => status).sort(),
      [201, 409, 409, 409, 409],
    );
    assert.equal((await seats(workspace, principalToken))['seatsUsed'], 1);
  });
});
