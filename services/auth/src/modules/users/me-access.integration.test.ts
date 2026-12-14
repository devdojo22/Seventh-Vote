import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Role, type User } from '@prisma/client';
import {
  addMember,
  callApi,
  createTestUser,
  createTestWorkspace,
  signIn,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';

/**
 * M2 P2/P3: GET /auth/me/access is what Django asks on every request. Once a workspace is archived, or a member
 * is removed, the very next call must give that token no workspace and no permissions (or refuse it outright),
 * so Django blocks the next request with no wait for the token to expire.
 */
void describe('GET /auth/me/access after archive or removal', { skip: skipWithoutDatabase }, () => {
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

  async function workspaceWithMembers() {
    const workspace = await createTestWorkspace(harness.prisma);
    const principal = await createTestUser(harness.prisma);
    const affiliate = await createTestUser(harness.prisma);
    const principalToken = await signIn(
      harness.services,
      principal,
      await addMember(harness.prisma, principal, workspace, Role.PRINCIPAL),
    );
    const affiliateToken = await signIn(
      harness.services,
      affiliate,
      await addMember(harness.prisma, affiliate, workspace, Role.AFFILIATE),
    );
    return { workspace, principal, affiliate, principalToken, affiliateToken };
  }

  async function access(token: string): Promise<Response> {
    return callApi(harness, 'GET', '/auth/me/access', token);
  }

  /** The response's JSON object, by field name. */
  async function bodyOf(response: Response): Promise<Map<string, unknown>> {
    const body: unknown = await response.json();
    assert.ok(typeof body === 'object' && body !== null && !Array.isArray(body), 'expected a JSON object');
    const fields: [string, unknown][] = Object.entries(body);
    return new Map(fields);
  }

  /** Has the workspace and its permissions now. */
  async function assertInWorkspace(token: string, workspaceId: string): Promise<void> {
    const response = await access(token);
    assert.equal(response.status, 200);
    const body = await bodyOf(response);
    assert.equal(body.get('activeWorkspaceId'), workspaceId);
    assert.notEqual(body.get('permissions') ?? null, null);
  }

  /** Lost the workspace: refused (401), or answered with no workspace, role, permissions or vote rules. */
  async function assertNoWorkspace(token: string): Promise<void> {
    const response = await access(token);
    if (response.status === 401) return;
    assert.equal(response.status, 200);
    const body = await bodyOf(response);
    assert.equal(body.get('activeWorkspaceId'), null);
    assert.equal(body.get('role'), null);
    assert.equal(body.get('permissions'), null);
    assert.equal(body.get('voteRules'), null);
  }

  void test('P2: archiving takes the workspace away from every member at once, and restoring gives it back', async () => {
    const { workspace, principalToken, affiliateToken } = await workspaceWithMembers();
    await assertInWorkspace(principalToken, workspace.id);
    await assertInWorkspace(affiliateToken, workspace.id);

    const archived = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/archive`, superAdminToken);
    assert.equal(archived.status, 204);
    await assertNoWorkspace(principalToken);
    await assertNoWorkspace(affiliateToken);

    const restored = await callApi(harness, 'POST', `/auth/admin/workspaces/${workspace.id}/restore`, superAdminToken);
    assert.equal(restored.status, 204);
    await assertInWorkspace(principalToken, workspace.id);
  });

  void test('a super-admin holds no membership, so has no workspace for Django (support access is P4)', async () => {
    await assertNoWorkspace(superAdminToken);
  });

  void test('P3: a removed member loses the workspace on their next call; the others keep it', async () => {
    const { workspace, affiliate, principalToken, affiliateToken } = await workspaceWithMembers();
    await assertInWorkspace(affiliateToken, workspace.id);

    const removed = await callApi(
      harness,
      'DELETE',
      `/auth/workspaces/${workspace.id}/members/${affiliate.id}`,
      principalToken,
    );
    assert.ok(removed.status === 200 || removed.status === 204, `remove member: ${removed.status}`);
    await assertNoWorkspace(affiliateToken);
    await assertInWorkspace(principalToken, workspace.id);
  });

  void test('P3: a membership deleted any other way is gone at once too', async () => {
    const { workspace, affiliate, affiliateToken } = await workspaceWithMembers();
    await harness.prisma.membership.deleteMany({ where: { userId: affiliate.id, workspaceId: workspace.id } });
    await assertNoWorkspace(affiliateToken);
  });

  void test('a token for one workspace never gets another workspace it is not a member of', async () => {
    const { workspace } = await workspaceWithMembers();
    const outsider = await createTestUser(harness.prisma);
    const otherWorkspace = await createTestWorkspace(harness.prisma);
    const outsiderToken = await signIn(
      harness.services,
      outsider,
      await addMember(harness.prisma, outsider, otherWorkspace, Role.PRINCIPAL),
    );
    const response = await access(outsiderToken);
    assert.equal(response.status, 200);
    const body = await bodyOf(response);
    assert.equal(body.get('activeWorkspaceId'), otherWorkspace.id);
    assert.notEqual(body.get('activeWorkspaceId'), workspace.id);
  });
});
