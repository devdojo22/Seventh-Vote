import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { PreviousPrincipalOutcome, Role, type User, type Workspace } from '@prisma/client';
import { pino } from 'pino';
import { HttpError } from '../../shared/errors/http-error.js';
import { randomToken, sha256 } from '../../shared/utils/hashing.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  invitationTokenSentTo,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';
import { WORKSPACE_ARCHIVED } from '../workspaces/workspace-access.service.js';

const context = { ip: '203.0.113.9', log: pino({ level: 'silent' }) };
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Invitations follow the membership they were written for: once someone joins, is promoted or is removed, their
 * other pending invitations to that workspace are withdrawn, and an invitation never changes an existing member's
 * rights. Writes also re-check, inside their transaction, that the workspace was not archived meanwhile.
 */
void describe('invitation lifecycle and archived workspaces', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;

  before(async () => {
    harness = await startTestHarness();
  });

  after(async () => {
    await harness.close();
  });

  async function workspaceWithPrincipal(): Promise<{ workspace: Workspace; principal: User }> {
    const workspace = await createTestWorkspace(harness.prisma);
    const principal = await createTestUser(harness.prisma);
    await addMember(harness.prisma, principal, workspace, Role.PRINCIPAL);
    return { workspace, principal };
  }

  /**
   * A pending, sent affiliate invitation written straight to the database: the leftover link of a race (sent while
   * an earlier one was being accepted) that the normal invite path can't produce. Returns its token.
   */
  async function leftoverInvitation(workspace: Workspace, email: string, invitedBy: User): Promise<string> {
    const token = randomToken();
    const now = new Date();
    await harness.prisma.invitation.create({
      data: {
        workspaceId: workspace.id,
        email,
        role: Role.AFFILIATE,
        canEditDossiers: true,
        canApproveDossiers: true,
        tokenHash: sha256(token),
        invitedById: invitedBy.id,
        expiresAt: new Date(now.getTime() + DAY_MS),
        createdAt: now,
        sentAt: now,
      },
    });
    return token;
  }

  function invitationByToken(token: string) {
    return harness.prisma.invitation.findUniqueOrThrow({ where: { tokenHash: sha256(token) } });
  }

  function membership(user: User, workspace: Workspace) {
    return harness.prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: user.id, workspaceId: workspace.id } },
    });
  }

  async function joinWith(user: User, token: string) {
    return harness.services.invitations.join(user, token, context);
  }

  async function assertRejected(run: Promise<unknown>, status: number, message?: string): Promise<void> {
    await assert.rejects(run, (error: unknown) => {
      assert.ok(error instanceof HttpError, `not an HttpError: ${String(error)}`);
      assert.equal(error.status, status);
      if (message !== undefined) assert.equal(error.message, message);
      return true;
    });
  }

  /** An affiliate who joined through a real invitation that granted both dossier rights. */
  async function invitedAffiliate(workspace: Workspace, principal: User): Promise<User> {
    const affiliate = await createTestUser(harness.prisma);
    await harness.services.workspaces.inviteAffiliate(
      principal.id,
      workspace.id,
      { email: affiliate.email, canEditDossiers: true, canApproveDossiers: true },
      context,
    );
    await joinWith(affiliate, invitationTokenSentTo(harness, affiliate.email));
    return affiliate;
  }

  void test('joining withdraws the other pending invitations, so rights taken away later stay away', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const affiliate = await createTestUser(harness.prisma);
    await harness.services.workspaces.inviteAffiliate(
      principal.id,
      workspace.id,
      { email: affiliate.email, canEditDossiers: true, canApproveDossiers: true },
      context,
    );
    const first = invitationTokenSentTo(harness, affiliate.email);
    const second = await leftoverInvitation(workspace, affiliate.email, principal);

    await joinWith(affiliate, first);
    assert.notEqual((await invitationByToken(second)).revokedAt, null, 'the other pending invitation is withdrawn');

    await harness.services.workspaces.setDossierGrants(
      principal.id,
      workspace.id,
      affiliate.id,
      { canApproveDossiers: false },
      context,
    );
    await assertRejected(joinWith(affiliate, second), 400);
    assert.equal((await membership(affiliate, workspace))?.canApproveDossiers, false);
  });

  void test('an invitation accepted by an existing member leaves their rights as the Principal set them', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const affiliate = await invitedAffiliate(workspace, principal);
    await harness.services.workspaces.setDossierGrants(
      principal.id,
      workspace.id,
      affiliate.id,
      { canEditDossiers: false, canApproveDossiers: false },
      context,
    );
    // A link that still slipped through (written after the join) is accepted, but grants nothing.
    const late = await leftoverInvitation(workspace, affiliate.email, principal);
    await joinWith(affiliate, late);
    const after = await membership(affiliate, workspace);
    assert.equal(after?.role, Role.AFFILIATE);
    assert.equal(after.canEditDossiers, false);
    assert.equal(after.canApproveDossiers, false);
  });

  void test('removing an affiliate withdraws their pending invitations, so an old link cannot bring them back', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const affiliate = await invitedAffiliate(workspace, principal);
    const leftover = await leftoverInvitation(workspace, affiliate.email, principal);

    await harness.services.workspaces.removeMember(principal.id, workspace.id, affiliate.id, context);
    assert.notEqual((await invitationByToken(leftover)).revokedAt, null);
    const removed = await harness.prisma.auditLog.findFirstOrThrow({
      where: { workspaceId: workspace.id, action: 'membership.removed' },
    });
    assert.deepEqual(removed.meta, { memberId: affiliate.id, invitationsWithdrawn: 1 });

    await assertRejected(joinWith(affiliate, leftover), 400);
    assert.equal(await membership(affiliate, workspace), null);
  });

  void test('a Principal replaced and removed loses their pending invitations too', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const successor = await invitedAffiliate(workspace, principal);
    const leftover = await leftoverInvitation(workspace, principal.email, principal);
    const admin = await createTestUser(harness.prisma, true);

    await harness.services.workspaces.designatePrincipal(
      admin.id,
      workspace.id,
      { email: successor.email, previousPrincipal: PreviousPrincipalOutcome.REMOVE },
      context,
    );
    assert.equal(await membership(principal, workspace), null);
    assert.notEqual((await invitationByToken(leftover)).revokedAt, null);
    await assertRejected(joinWith(principal, leftover), 400);
    assert.equal(await membership(principal, workspace), null);
  });

  void test('writes that start before an archive lands are refused inside their transaction', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const affiliate = await invitedAffiliate(workspace, principal);
    // Archived after the access check would have passed: the services are called directly, as the routes would.
    await harness.prisma.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });
    const before = await harness.prisma.auditLog.count({ where: { workspaceId: workspace.id } });

    await assertRejected(
      harness.services.workspaces.updateCouncilProfile(principal.id, workspace.id, null, context),
      409,
      WORKSPACE_ARCHIVED,
    );
    await assertRejected(
      harness.services.workspaces.setDossierGrants(
        principal.id,
        workspace.id,
        affiliate.id,
        { canApproveDossiers: false },
        context,
      ),
      409,
      WORKSPACE_ARCHIVED,
    );
    await assertRejected(
      harness.services.workspaces.removeMember(principal.id, workspace.id, affiliate.id, context),
      409,
      WORKSPACE_ARCHIVED,
    );

    const kept = await membership(affiliate, workspace);
    assert.equal(kept?.canApproveDossiers, true, 'nothing changed');
    assert.equal(await harness.prisma.auditLog.count({ where: { workspaceId: workspace.id } }), before);
  });
});
