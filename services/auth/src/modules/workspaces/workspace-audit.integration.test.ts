import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Role, type Prisma, type User, type Workspace } from '@prisma/client';
import type { AuditAction } from '../audit/audit.types.js';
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

void describe('workspace actions and their audit entries', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let superAdmin: User;
  let superAdminToken: string;

  before(async () => {
    harness = await startTestHarness();
    superAdmin = await createTestUser(harness.prisma, true);
    superAdminToken = await signIn(harness.services, superAdmin);
  });

  after(async () => {
    await harness.close();
  });

  function entries(workspaceId: string, action: AuditAction) {
    return harness.prisma.auditLog.findMany({ where: { workspaceId, action }, orderBy: { createdAt: 'asc' } });
  }

  function metaOf(entry: { meta: Prisma.JsonValue } | undefined): Record<string, unknown> {
    const meta = entry?.meta;
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return {};
    return { ...meta };
  }

  async function councilProfileIn(response: Response): Promise<unknown> {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && 'councilProfile' in body ? body.councilProfile : undefined;
  }

  async function workspaceWithPrincipal() {
    const workspace = await createTestWorkspace(harness.prisma);
    const principal = await createTestUser(harness.prisma);
    const membership = await addMember(harness.prisma, principal, workspace, Role.PRINCIPAL);
    return { workspace, principal, principalToken: await signIn(harness.services, principal, membership) };
  }

  async function withFailingAuditFor(workspace: Workspace, run: () => Promise<void>): Promise<void> {
    const suffix = workspace.id.replaceAll('-', '');
    const fn = `auth.test_reject_audit_${suffix}`;
    const trigger = `test_reject_audit_${suffix}`;
    await harness.prisma.$executeRawUnsafe(`
      CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.workspace_id = '${workspace.id}'::uuid THEN RAISE EXCEPTION 'audit store unavailable (test)'; END IF;
        RETURN NEW;
      END $$`);
    await harness.prisma.$executeRawUnsafe(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON auth.audit_log FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    );
    try {
      await run();
    } finally {
      await harness.prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON auth.audit_log`);
      await harness.prisma.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);
    }
  }

  void test('archive and restore each store one entry with the actor and request address', async () => {
    const workspace = await createTestWorkspace(harness.prisma);

    const archived = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/archive`, superAdminToken);
    assert.equal(archived.status, 204);
    const again = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/archive`, superAdminToken);
    assert.equal(again.status, 409);
    const restored = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/restore`, superAdminToken);
    assert.equal(restored.status, 204);

    const [archive, ...extraArchives] = await entries(workspace.id, 'workspace.archived');
    assert.equal(extraArchives.length, 0, 'a refused archive records nothing');
    assert.equal(archive?.userId, superAdmin.id);
    assert.notEqual(archive.ip, null);
    assert.equal((await entries(workspace.id, 'workspace.restored')).length, 1);
  });

  void test('an archive whose audit entry cannot be stored is rolled back', async () => {
    const workspace = await createTestWorkspace(harness.prisma);

    await withFailingAuditFor(workspace, async () => {
      const response = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/archive`, superAdminToken);
      assert.equal(response.status, 500);
    });

    const current = await harness.prisma.workspace.findUnique({ where: { id: workspace.id } });
    assert.equal(current?.archivedAt, null, 'the workspace is still active');
    assert.equal((await entries(workspace.id, 'workspace.archived')).length, 0);
  });

  void test('removing an Affiliate whose audit entry cannot be stored is rolled back', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    const affiliate = await createTestUser(harness.prisma);
    await addMember(harness.prisma, affiliate, workspace, Role.AFFILIATE);

    await withFailingAuditFor(workspace, async () => {
      const path = `/auth/workspaces/${workspace.id}/members/${affiliate.id}`;
      assert.equal((await callApi(harness, 'DELETE', path, principalToken)).status, 500);
    });

    const membership = await harness.prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: affiliate.id, workspaceId: workspace.id } },
    });
    assert.equal(membership?.role, Role.AFFILIATE, 'the Affiliate is still a member');
  });

  void test('an invitation whose created entry cannot be stored after its email went out is never usable', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    const email = `affiliate-${randomUUID()}@example.com`;

    await withFailingAuditFor(workspace, async () => {
      const path = `/auth/workspaces/${workspace.id}/invitations`;
      const response = await callApi(harness, 'POST', path, principalToken, { email });
      assert.equal(response.status, 500);
      const body: unknown = await response.json();
      assert.ok(typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string');
      assert.match(body.error, /email was sent, but the invitation could not be saved/);
    });

    const [invitation, ...more] = await harness.prisma.invitation.findMany({ where: { workspaceId: workspace.id } });
    assert.equal(more.length, 0);
    assert.equal(invitation?.sentAt, null, 'never marked sent, so its link is refused');
    assert.equal((await entries(workspace.id, 'invitation.created')).length, 0);
    const token = invitationTokenSentTo(harness, email);
    const preview = await fetch(`${harness.baseUrl}/auth/invitations/inspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(preview.status, 400);
  });

  void test('a direct Principal transfer stores its entry with the existing metadata', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const successor = await createTestUser(harness.prisma);
    await addMember(harness.prisma, successor, workspace, Role.AFFILIATE);

    const response = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/principal`, superAdminToken, {
      email: successor.email,
      previousPrincipal: 'KEEP_AS_AFFILIATE',
    });
    assert.equal(response.status, 200);

    const [entry, ...others] = await entries(workspace.id, 'workspace.principal_transferred');
    assert.equal(others.length, 0);
    assert.equal(entry?.userId, superAdmin.id);
    assert.deepEqual(metaOf(entry), {
      fromUserId: principal.id,
      toUserId: successor.id,
      previousPrincipalOutcome: 'KEEP_AS_AFFILIATE',
    });
  });

  void test('a Principal transfer completed by accepting an invitation stores both entries with it', async () => {
    const { workspace, principal } = await workspaceWithPrincipal();
    const email = `successor-${randomUUID()}@example.com`;

    const designated = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/principal`, superAdminToken, {
      email,
    });
    assert.equal(designated.status, 202, 'a non-member is invited rather than made Principal at once');
    const [created] = await entries(workspace.id, 'invitation.created');
    assert.equal(metaOf(created)['role'], Role.PRINCIPAL);

    const password = 'a-long-test-passphrase-42';
    const accepted = await fetch(`${harness.baseUrl}/auth/invitations/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: invitationTokenSentTo(harness, email),
        firstName: 'New',
        lastName: 'Principal',
        password,
        confirmPassword: password,
      }),
    });
    assert.equal(accepted.status, 201);

    const successor = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
    const [acceptance] = await entries(workspace.id, 'invitation.accepted');
    assert.equal(acceptance?.userId, successor.id);
    assert.equal(metaOf(acceptance)['newAccount'], true);
    const [transfer, ...others] = await entries(workspace.id, 'workspace.principal_transferred');
    assert.equal(others.length, 0);
    assert.equal(transfer?.userId, superAdmin.id, 'attributed to the super-admin who designated the successor');
    assert.deepEqual(metaOf(transfer), {
      fromUserId: principal.id,
      toUserId: successor.id,
      previousPrincipalOutcome: 'REMOVE',
    });
  });

  void test('settings, member permissions and removal store entries; refused requests store none', async () => {
    const { workspace, principal, principalToken } = await workspaceWithPrincipal();
    const affiliate = await createTestUser(harness.prisma);
    await addMember(harness.prisma, affiliate, workspace, Role.AFFILIATE);
    const settingsPath = `/auth/workspaces/${workspace.id}/settings`;
    const memberPath = `/auth/workspaces/${workspace.id}/members/${affiliate.id}`;
    const principalPath = `/auth/workspaces/${workspace.id}/members/${principal.id}`;

    const expectedUpdatedAt = workspace.updatedAt.toISOString();
    const invalid = await callApi(harness, 'PUT', settingsPath, principalToken, {
      voteRules: { bodySize: 13, majorityThreshold: 14, quorum: 7 },
      expectedUpdatedAt,
    });
    assert.equal(invalid.status, 400);
    const saved = await callApi(harness, 'PUT', settingsPath, principalToken, {
      voteRules: { bodySize: 13, majorityThreshold: 7, quorum: 7 },
      expectedUpdatedAt,
    });
    assert.equal(saved.status, 200);
    assert.equal((await callApi(harness, 'PATCH', memberPath, principalToken, { canEditDossiers: true })).status, 200);
    assert.equal((await callApi(harness, 'DELETE', principalPath, principalToken)).status, 409);
    assert.equal((await callApi(harness, 'DELETE', memberPath, principalToken)).status, 204);

    const [settings, ...moreSettings] = await entries(workspace.id, 'workspace.settings_updated');
    assert.equal(moreSettings.length, 0, 'the invalid update stored nothing');
    assert.deepEqual(metaOf(settings), {
      bodySize: 13,
      majorityThreshold: 7,
      quorum: 7,
      actions: '',
      recusal: 'excluded',
      tieBreak: 'fails',
    });
    const [update] = await entries(workspace.id, 'membership.updated');
    assert.deepEqual(metaOf(update), { memberId: affiliate.id, canEditDossiers: true });
    const removals = await entries(workspace.id, 'membership.removed');
    assert.equal(removals.length, 1, 'the refused removal of the Principal stored nothing');
    assert.deepEqual(metaOf(removals[0]), { memberId: affiliate.id, invitationsWithdrawn: 0 });
    assert.equal(removals[0]?.userId, principal.id);
  });

  void test('the council profile is saved and cleared with one entry each; refused requests store none', async () => {
    const { workspace, principal, principalToken } = await workspaceWithPrincipal();
    const affiliate = await createTestUser(harness.prisma);
    const membership = await addMember(harness.prisma, affiliate, workspace, Role.AFFILIATE);
    const affiliateToken = await signIn(harness.services, affiliate, membership);
    const path = `/auth/workspaces/${workspace.id}/council-profile`;
    const profile = {
      termLabel: '2024–27',
      snapshotLabel: 'Research snapshot',
      snapshotNote: '',
      rulesOfProcedure: { name: 'Rules', url: 'https://example.gov/rules.pdf', label: 'Council Rules' },
      procedure: {
        oneShotStakes: null,
        committeeReferralHint: '',
        committeeChairHint: '',
        attendanceNote: '',
        consentNote: 'Any one member may pull an item from consent.',
      },
      research: { sourceCaveats: ['Recaps are unverified.'], knownLimitations: '' },
    };

    const expectedUpdatedAt = workspace.updatedAt.toISOString();
    const body = { councilProfile: profile, expectedUpdatedAt };
    assert.equal((await callApi(harness, 'PUT', path, affiliateToken, body)).status, 403);
    const insecure = { ...profile, rulesOfProcedure: { ...profile.rulesOfProcedure, url: 'http://example.gov' } };
    const insecureBody = { councilProfile: insecure, expectedUpdatedAt };
    assert.equal((await callApi(harness, 'PUT', path, principalToken, insecureBody)).status, 400);

    const saved = await callApi(harness, 'PUT', path, principalToken, body);
    assert.equal(saved.status, 200);
    assert.deepEqual(await councilProfileIn(saved), profile);
    const read = await callApi(harness, 'GET', `/auth/workspaces/${workspace.id}/settings`, affiliateToken);
    assert.deepEqual(await councilProfileIn(read), profile);

    const current = await harness.prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } });
    const cleared = await callApi(harness, 'PUT', path, principalToken, {
      councilProfile: null,
      expectedUpdatedAt: current.updatedAt.toISOString(),
    });
    assert.equal(await councilProfileIn(cleared), null);
    const stored = await harness.prisma.workspace.findUnique({ where: { id: workspace.id } });
    assert.equal(stored?.councilProfile, null, 'cleared to a database NULL');

    const [set, clear, ...more] = await entries(workspace.id, 'workspace.profile_updated');
    assert.equal(more.length, 0, 'the refused and invalid requests stored nothing');
    assert.equal(set?.userId, principal.id);
    assert.deepEqual(metaOf(set), {
      cleared: false,
      changed: 'termLabel,snapshotLabel,snapshotNote,rulesOfProcedure,procedure,research',
    });
    assert.equal(metaOf(clear)['cleared'], true);
  });

  void test('a council profile whose audit entry cannot be stored is rolled back', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    const path = `/auth/workspaces/${workspace.id}/council-profile`;
    const profile = {
      termLabel: '2024–27',
      snapshotLabel: '',
      snapshotNote: '',
      rulesOfProcedure: null,
      procedure: {
        oneShotStakes: null,
        committeeReferralHint: '',
        committeeChairHint: '',
        attendanceNote: '',
        consentNote: '',
      },
      research: { sourceCaveats: [], knownLimitations: '' },
    };

    await withFailingAuditFor(workspace, async () => {
      const body = { councilProfile: profile, expectedUpdatedAt: workspace.updatedAt.toISOString() };
      assert.equal((await callApi(harness, 'PUT', path, principalToken, body)).status, 500);
    });

    const stored = await harness.prisma.workspace.findUnique({ where: { id: workspace.id } });
    assert.equal(stored?.councilProfile, null, 'the profile was not saved');
  });

  void test('a save based on settings someone else has changed since is refused and changes nothing', async () => {
    const { workspace, principalToken } = await workspaceWithPrincipal();
    const settingsPath = `/auth/workspaces/${workspace.id}/settings`;
    const opened = workspace.updatedAt.toISOString();
    const rules = (bodySize: number, expectedUpdatedAt: string) => ({
      voteRules: { bodySize, majorityThreshold: 5, quorum: 5 },
      expectedUpdatedAt,
    });

    const [first, second] = await Promise.all([
      callApi(harness, 'PUT', settingsPath, principalToken, rules(9, opened)),
      callApi(harness, 'PUT', settingsPath, superAdminToken, rules(11, opened)),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409], 'only one of two saves at once goes through');
    const refused = first.status === 409 ? first : second;
    assert.match(await refused.text(), /"code":"version_conflict"/);

    const saved = await harness.prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } });
    assert.equal(saved.voteBodySize, first.status === 200 ? 9 : 11);
    const profilePath = `/auth/workspaces/${workspace.id}/council-profile`;
    const staleProfile = { councilProfile: null, expectedUpdatedAt: opened };
    assert.equal((await callApi(harness, 'PUT', profilePath, principalToken, staleProfile)).status, 409);
    assert.equal((await entries(workspace.id, 'workspace.settings_updated')).length, 1);
    assert.equal((await entries(workspace.id, 'workspace.profile_updated')).length, 0);

    const retried = await callApi(harness, 'PUT', settingsPath, principalToken, rules(10, saved.updatedAt.toISOString()));
    assert.equal(retried.status, 200, 'saving again from the latest settings works');
  });

  void test('creating a workspace and revoking an invitation store one entry each', async () => {
    const slug = `audit-${randomUUID()}`;
    const created = await callApi(harness, 'POST', '/auth/admin/workspaces', superAdminToken, { name: 'Audit', slug });
    assert.equal(created.status, 201);
    const duplicate = await callApi(harness, 'POST', '/auth/admin/workspaces', superAdminToken, { name: 'Dup', slug });
    assert.equal(duplicate.status, 409);
    const workspace = await harness.prisma.workspace.findUniqueOrThrow({ where: { slug } });
    const [creation, ...moreCreations] = await entries(workspace.id, 'workspace.created');
    assert.equal(moreCreations.length, 0);
    assert.deepEqual(metaOf(creation), { slug });

    const { workspace: team, principalToken } = await workspaceWithPrincipal();
    const invited = await callApi(harness, 'POST', `/auth/workspaces/${team.id}/invitations`, principalToken, {
      email: `affiliate-${randomUUID()}@example.com`,
    });
    assert.equal(invited.status, 201);
    const [invitation] = await harness.prisma.invitation.findMany({ where: { workspaceId: team.id } });
    assert.ok(invitation);
    const revokePath = `/auth/workspaces/${team.id}/invitations/${invitation.id}`;
    assert.equal((await callApi(harness, 'DELETE', revokePath, principalToken)).status, 204);
    assert.equal((await callApi(harness, 'DELETE', revokePath, principalToken)).status, 404);
    const revocations = await entries(team.id, 'invitation.revoked');
    assert.equal(revocations.length, 1);
    assert.deepEqual(metaOf(revocations[0]), { invitationId: invitation.id });
  });

  void test('workspace isolation and super-admin access are unchanged', async () => {
    const { workspace: mine } = await workspaceWithPrincipal();
    const { workspace: theirs } = await workspaceWithPrincipal();
    const affiliate = await createTestUser(harness.prisma);
    const membership = await addMember(harness.prisma, affiliate, mine, Role.AFFILIATE);
    const affiliateToken = await signIn(harness.services, affiliate, membership);

    assert.equal((await callApi(harness, 'GET', `/auth/workspaces/${mine.id}/settings`, affiliateToken)).status, 200);
    assert.equal((await callApi(harness, 'GET', `/auth/workspaces/${mine.id}/members`, affiliateToken)).status, 403);
    assert.equal((await callApi(harness, 'GET', `/auth/workspaces/${theirs.id}/settings`, affiliateToken)).status, 403);
    const rules = {
      voteRules: { bodySize: 9, majorityThreshold: 5, quorum: 5 },
      expectedUpdatedAt: mine.updatedAt.toISOString(),
    };
    assert.equal((await callApi(harness, 'PUT', `/auth/workspaces/${mine.id}/settings`, affiliateToken, rules)).status, 403);

    const support = await callApi(harness, 'GET', `/auth/workspaces/${theirs.id}/members`, superAdminToken);
    assert.equal(support.status, 200);
    const [access] = await entries(theirs.id, 'admin.workspace_access');
    assert.equal(access?.userId, superAdmin.id);
    assert.equal((await entries(mine.id, 'workspace.settings_updated')).length, 0);
  });
});
