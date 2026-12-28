import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  PreviousPrincipalOutcome,
  Role,
  type Membership,
  type PrismaClient,
  type User,
  type Workspace,
} from '@prisma/client';
import { pino } from 'pino';
import { HttpError } from '../../shared/errors/http-error.js';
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
import { PrismaUserRepository } from '../users/user.repository.js';
import { PrismaMembershipRepository } from './membership.repository.js';
import { WORKSPACE_ARCHIVED } from './workspace-access.service.js';
import { PrismaWorkspaceRepository } from './workspace.repository.js';
import { WorkspaceService } from './workspace.service.js';

const context = { ip: '203.0.113.40', log: pino({ level: 'silent' }) };

class MembershipsChangedAfterLookup extends PrismaMembershipRepository {
  private pending: (() => Promise<void>) | null;

  constructor(prisma: PrismaClient, meanwhile: () => Promise<void>) {
    super(prisma);
    this.pending = meanwhile;
  }

  override async find(userId: string, workspaceId: string): Promise<Membership | null> {
    const found = await super.find(userId, workspaceId);
    const meanwhile = this.pending;
    this.pending = null;
    if (meanwhile !== null) await meanwhile();
    return found;
  }
}

void describe('Principal transfer refusals', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let admin: User;

  before(async () => {
    harness = await startTestHarness();
    admin = await createTestUser(harness.prisma, true);
  });

  after(async () => {
    await harness.close();
  });

  async function workspaceWithPrincipalAndAffiliate(): Promise<{
    workspace: Workspace;
    principal: User;
    affiliate: User;
  }> {
    const workspace = await createTestWorkspace(harness.prisma);
    const principal = await createTestUser(harness.prisma);
    const affiliate = await createTestUser(harness.prisma);
    await addMember(harness.prisma, principal, workspace, Role.PRINCIPAL);
    await addMember(harness.prisma, affiliate, workspace, Role.AFFILIATE);
    return { workspace, principal, affiliate };
  }

  function serviceWhere(meanwhile: () => Promise<void>): WorkspaceService {
    const { prisma } = harness;
    return new WorkspaceService({
      workspaces: new PrismaWorkspaceRepository(prisma),
      memberships: new MembershipsChangedAfterLookup(prisma, meanwhile),
      users: new PrismaUserRepository(prisma),
      invitations: harness.services.invitations,
      now: () => new Date(),
    });
  }

  async function assertRefused(run: Promise<unknown>, status: number, message: string): Promise<void> {
    await assert.rejects(run, (error: unknown) => {
      assert.ok(error instanceof HttpError, `not an HttpError: ${String(error)}`);
      assert.equal(error.status, status);
      assert.equal(error.message, message);
      return true;
    });
  }

  async function assertUnchanged(workspace: Workspace, principal: User): Promise<void> {
    const principals = await harness.prisma.membership.findMany({
      where: { workspaceId: workspace.id, role: Role.PRINCIPAL },
    });
    assert.deepEqual(
      principals.map((membership) => membership.userId),
      [principal.id],
      'the Principal is unchanged',
    );
    assert.equal(
      await harness.prisma.auditLog.count({
        where: { workspaceId: workspace.id, action: 'workspace.principal_transferred' },
      }),
      0,
    );
  }

  void test('naming the current Principal is refused with 409 over HTTP', async () => {
    const { workspace, principal } = await workspaceWithPrincipalAndAffiliate();

    const response = await fetch(`${harness.baseUrl}/auth/admin/workspaces/${workspace.id}/principal`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': randomClientIp(),
        authorization: `Bearer ${await signIn(harness.services, admin)}`,
      },
      body: JSON.stringify({ email: principal.email, previousPrincipal: PreviousPrincipalOutcome.KEEP_AS_AFFILIATE }),
    });

    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'This user is already the Principal' });
    await assertUnchanged(workspace, principal);
  });

  void test('an archived or missing workspace is refused before anything is looked up', async () => {
    const { workspace, principal, affiliate } = await workspaceWithPrincipalAndAffiliate();
    await harness.prisma.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });
    const input = { email: affiliate.email, previousPrincipal: PreviousPrincipalOutcome.REMOVE };

    await assertRefused(
      harness.services.workspaces.designatePrincipal(admin.id, workspace.id, input, context),
      409,
      WORKSPACE_ARCHIVED,
    );
    await assertRefused(
      harness.services.workspaces.designatePrincipal(admin.id, randomUUID(), input, context),
      404,
      'Workspace not found',
    );
    await assertUnchanged(workspace, principal);
    assert.equal(
      await harness.prisma.invitation.count({ where: { workspaceId: workspace.id } }),
      0,
      'no invitation either',
    );
  });

  void test('a member who leaves before the transfer runs is refused with 409, and nothing changes', async () => {
    const { workspace, principal, affiliate } = await workspaceWithPrincipalAndAffiliate();
    const service = serviceWhere(async () => {
      await harness.prisma.membership.delete({
        where: { userId_workspaceId: { userId: affiliate.id, workspaceId: workspace.id } },
      });
    });

    await assertRefused(
      service.designatePrincipal(
        admin.id,
        workspace.id,
        { email: affiliate.email, previousPrincipal: PreviousPrincipalOutcome.REMOVE },
        context,
      ),
      409,
      'This person left the workspace meanwhile. Try again.',
    );
    await assertUnchanged(workspace, principal);
  });

  void test('a workspace archived before the transfer runs is refused with 409, and nothing changes', async () => {
    const { workspace, principal, affiliate } = await workspaceWithPrincipalAndAffiliate();
    const service = serviceWhere(async () => {
      await harness.prisma.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });
    });

    await assertRefused(
      service.designatePrincipal(
        admin.id,
        workspace.id,
        { email: affiliate.email, previousPrincipal: PreviousPrincipalOutcome.REMOVE },
        context,
      ),
      409,
      'The workspace was archived or deleted meanwhile.',
    );
    await assertUnchanged(workspace, principal);
    const kept = await harness.prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: affiliate.id, workspaceId: workspace.id } },
    });
    assert.equal(kept?.role, Role.AFFILIATE);
  });
});
