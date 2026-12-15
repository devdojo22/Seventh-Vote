/**
 * Permanent workspace deletion against a real PostgreSQL database with both schemas migrated:
 * `auth` (Prisma) and `app` (Django). Skipped unless TEST_DATABASE_URL is set.
 *
 * TEST_DATABASE_URL must point at a disposable database whose name contains "test", with `?schema=auth`,
 * e.g. postgresql://user:pass@localhost:5433/seventh_vote_test?schema=auth. Prepare it with
 * `npx prisma migrate deploy` (this service) and `python manage.py migrate` (services/api), the `app` schema
 * created first as db/init/01-schemas.sql does. The tests add rows under fresh ids and never delete anything
 * they did not create.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { PrismaClient, Role } from '@prisma/client';
import { PrismaWorkspaceRepository } from './workspace.repository.js';

const DATABASE_URL = process.env['TEST_DATABASE_URL'];

function assertDisposableDatabase(url: string): void {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!name.toLowerCase().includes('test')) {
    throw new Error(`TEST_DATABASE_URL must name a disposable test database (name containing "test"), got "${name}"`);
  }
}

/** Every table of the Django `app` schema that holds workspace data, directly or through a parent row. */
const APP_TABLES = [
  'members',
  'dossiers',
  'dossier_versions',
  'key_records',
  'voice_quotes',
  'review_status_changes',
  'dossier_archive_events',
  'council_officers',
  'dossier_embeddings',
  'simulation_runs',
] as const;
type AppTable = (typeof APP_TABLES)[number];

/** Rows of one workspace in each app table, following the parent rows for tables without workspace_id. */
const FOOTPRINT_SQL: Record<AppTable, string> = {
  members: 'SELECT count(*)::int AS n FROM app.members WHERE workspace_id = $1::uuid',
  dossiers: 'SELECT count(*)::int AS n FROM app.dossiers WHERE workspace_id = $1::uuid',
  dossier_versions: `SELECT count(*)::int AS n FROM app.dossier_versions v
    JOIN app.dossiers d ON d.id = v.dossier_id WHERE d.workspace_id = $1::uuid`,
  key_records: `SELECT count(*)::int AS n FROM app.key_records k JOIN app.dossier_versions v ON v.id = k.version_id
    JOIN app.dossiers d ON d.id = v.dossier_id WHERE d.workspace_id = $1::uuid`,
  voice_quotes: `SELECT count(*)::int AS n FROM app.voice_quotes q JOIN app.dossier_versions v ON v.id = q.version_id
    JOIN app.dossiers d ON d.id = v.dossier_id WHERE d.workspace_id = $1::uuid`,
  review_status_changes: `SELECT count(*)::int AS n FROM app.review_status_changes r
    JOIN app.dossier_versions v ON v.id = r.version_id
    JOIN app.dossiers d ON d.id = v.dossier_id WHERE d.workspace_id = $1::uuid`,
  dossier_archive_events: `SELECT count(*)::int AS n FROM app.dossier_archive_events e
    JOIN app.dossiers d ON d.id = e.dossier_id WHERE d.workspace_id = $1::uuid`,
  council_officers: 'SELECT count(*)::int AS n FROM app.council_officers WHERE workspace_id = $1::uuid',
  dossier_embeddings: 'SELECT count(*)::int AS n FROM app.dossier_embeddings WHERE workspace_id = $1::uuid',
  simulation_runs: 'SELECT count(*)::int AS n FROM app.simulation_runs WHERE workspace_id = $1::uuid',
};

interface Column {
  name: string;
  type: string;
}

interface SeedOptions {
  officers?: boolean;
  embeddings?: boolean;
  simulationRuns?: boolean;
}

interface SeededWorkspace {
  id: string;
  slug: string;
  memberId: string;
}

void describe('permanent workspace deletion (database)', { skip: DATABASE_URL === undefined ? 'TEST_DATABASE_URL is not set' : false }, () => {
  let prisma: PrismaClient;
  let repository: PrismaWorkspaceRepository;
  let superAdminId: string;
  let principalId: string;
  const requiredColumns = new Map<string, Column[]>();

  before(async () => {
    const url = DATABASE_URL ?? '';
    assertDisposableDatabase(url);
    prisma = new PrismaClient({ datasourceUrl: url });
    repository = new PrismaWorkspaceRepository(prisma);
    const [schema] = await prisma.$queryRaw<{ present: boolean }[]>`
      SELECT to_regclass('app.simulation_runs') IS NOT NULL AS present`;
    assert.equal(schema?.present, true, 'the app schema must be migrated (python manage.py migrate)');

    superAdminId = (await prisma.user.create({
      data: { email: `admin-${randomUUID()}@test.invalid`, passwordHash: 'x', isSuperAdmin: true },
    })).id;
    // One person who is Principal of every test workspace: their account must survive each deletion.
    principalId = (await prisma.user.create({
      data: { email: `principal-${randomUUID()}@test.invalid`, passwordHash: 'x' },
    })).id;
  });

  after(async () => {
    await prisma.$disconnect();
  });

  /** NOT NULL columns without a default, with their SQL type, read from the live schema. */
  async function columnsOf(table: string): Promise<Column[]> {
    const cached = requiredColumns.get(table);
    if (cached) return cached;
    const columns = await prisma.$queryRawUnsafe<Column[]>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
         FROM pg_attribute a
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = ('app.' || $1)::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attnotnull AND d.adbin IS NULL`,
      table,
    );
    requiredColumns.set(table, columns);
    return columns;
  }

  function placeholderFor(type: string): unknown {
    if (type === 'uuid') return randomUUID();
    if (type === 'boolean') return false;
    if (type === 'integer' || type === 'bigint' || type === 'smallint') return 1;
    if (type.startsWith('timestamp')) return new Date().toISOString();
    if (type === 'date') return '2026-01-01';
    if (type === 'jsonb' || type === 'json') return '{}';
    // pgvector's type sits outside the test connection's search_path, so it is schema-qualified: `public`
    // (db/init/01-schemas.sql) or `app` (installed by the ai app's first migration).
    const vector = /^(?:\w+\.)?vector\((\d+)\)$/.exec(type);
    if (vector?.[1]) return `[${new Array<number>(Number(vector[1])).fill(0).join(',')}]`;
    return 'test';
  }

  /** Inserts one row, filling every required column the test does not care about with a valid placeholder. */
  async function insertRow(table: AppTable, values: Record<string, unknown>): Promise<string> {
    const id = randomUUID();
    const row: Record<string, unknown> = { id, ...values };
    const types = new Map<string, string>();
    for (const column of await columnsOf(table)) {
      types.set(column.name, column.type);
      if (!(column.name in row)) row[column.name] = placeholderFor(column.type);
    }
    const names = Object.keys(row);
    const casts = names.map((name, i) => `$${i + 1}::${types.get(name) ?? 'uuid'}`);
    await prisma.$executeRawUnsafe(
      `INSERT INTO app."${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${casts.join(', ')})`,
      ...names.map((name) => row[name]),
    );
    return id;
  }

  /** An archived workspace with auth rows (Principal, session, invitation, audit) and a full dossier. */
  async function seedWorkspace(options: SeedOptions = {}): Promise<SeededWorkspace> {
    const slug = `deletion-test-${randomUUID()}`;
    const workspace = await prisma.workspace.create({ data: { name: slug, slug, archivedAt: new Date() } });
    const ws = workspace.id;
    await prisma.membership.create({ data: { userId: principalId, workspaceId: ws, role: Role.PRINCIPAL } });
    await prisma.refreshToken.create({
      data: {
        userId: principalId,
        workspaceId: ws,
        tokenHash: randomUUID(),
        sessionId: randomUUID(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    await prisma.invitation.create({
      data: {
        workspaceId: ws,
        email: `invitee-${randomUUID()}@test.invalid`,
        role: Role.AFFILIATE,
        tokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    await prisma.auditLog.create({ data: { action: 'test.seeded', workspaceId: ws, userId: principalId } });

    const memberId = await insertRow('members', { workspace_id: ws, slug: `member-${randomUUID()}` });
    const dossierId = await insertRow('dossiers', { workspace_id: ws, member_id: memberId });
    const versionId = await insertRow('dossier_versions', { dossier_id: dossierId, version_no: 1 });
    await prisma.$executeRaw`UPDATE app.dossiers SET current_version_id = ${versionId}::uuid WHERE id = ${dossierId}::uuid`;
    await insertRow('key_records', { version_id: versionId, lineage_id: randomUUID() });
    await insertRow('voice_quotes', { version_id: versionId, lineage_id: randomUUID() });
    await insertRow('review_status_changes', { version_id: versionId });
    await insertRow('dossier_archive_events', { dossier_id: dossierId });
    if (options.officers) await insertRow('council_officers', { workspace_id: ws, member_id: memberId });
    if (options.embeddings) {
      await insertRow('dossier_embeddings', { workspace_id: ws, member_id: memberId, dossier_version_id: versionId });
    }
    if (options.simulationRuns) await insertRow('simulation_runs', { workspace_id: ws });
    return { id: ws, slug, memberId };
  }

  async function footprint(workspaceId: string): Promise<Map<AppTable, number>> {
    const counts = new Map<AppTable, number>();
    for (const table of APP_TABLES) {
      const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(FOOTPRINT_SQL[table], workspaceId);
      counts.set(table, row?.n ?? 0);
    }
    return counts;
  }

  function deleteWorkspace(workspace: SeededWorkspace): Promise<string> {
    return repository.deletePermanently(workspace.id, workspace.slug, { userId: superAdminId, ip: null }, new Date());
  }

  async function assertFullyDeleted(workspace: SeededWorkspace): Promise<void> {
    assert.equal(await prisma.workspace.count({ where: { id: workspace.id } }), 0, 'workspace row');
    assert.equal(await prisma.membership.count({ where: { workspaceId: workspace.id } }), 0, 'memberships');
    assert.equal(await prisma.invitation.count({ where: { workspaceId: workspace.id } }), 0, 'invitations');
    // The audit trail is kept, still under the deleted workspace's id: its history, then the deletion itself.
    const trail = await prisma.auditLog.findMany({ where: { workspaceId: workspace.id }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(
      trail.map((entry) => entry.action),
      ['test.seeded', 'workspace.deleted'],
      'audit history kept under the workspace id',
    );
    for (const [table, count] of await footprint(workspace.id)) {
      assert.equal(count, 0, `app.${table} still has rows for the deleted workspace`);
    }
    assert.equal(await prisma.user.count({ where: { id: principalId } }), 1, 'user accounts are kept');
    const record = await prisma.auditLog.findFirst({
      where: { action: 'workspace.deleted', userId: superAdminId, meta: { path: ['workspaceName'], equals: workspace.slug } },
    });
    assert.ok(record, 'the platform keeps a record of the deletion');
  }

  void test('the app schema has no workspace table this suite (and deleteAppData) does not know about', async () => {
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'app' AND table_type = 'BASE TABLE'
         AND table_name NOT LIKE 'auth\_%' AND table_name NOT LIKE 'django\_%'`;
    const known: readonly string[] = APP_TABLES;
    const unknown = tables.map((t) => t.table_name).filter((name) => !known.includes(name));
    assert.deepEqual(unknown, [], 'new app table(s): add them to deleteAppData (workspace.repository.ts) and APP_TABLES');
  });

  void test('deletes a workspace that has council officers', async () => {
    const workspace = await seedWorkspace({ officers: true });
    assert.equal((await footprint(workspace.id)).get('council_officers'), 1);
    assert.equal(await deleteWorkspace(workspace), 'deleted');
    await assertFullyDeleted(workspace);
  });

  void test('deletes a workspace that has dossier embeddings', async () => {
    const workspace = await seedWorkspace({ embeddings: true });
    assert.equal((await footprint(workspace.id)).get('dossier_embeddings'), 1);
    assert.equal(await deleteWorkspace(workspace), 'deleted');
    await assertFullyDeleted(workspace);
  });

  void test('deletes a workspace that has simulation runs', async () => {
    const workspace = await seedWorkspace({ simulationRuns: true });
    assert.equal((await footprint(workspace.id)).get('simulation_runs'), 1);
    assert.equal(await deleteWorkspace(workspace), 'deleted');
    await assertFullyDeleted(workspace);
  });

  void test('deletes a workspace that has every kind of related record', async () => {
    const workspace = await seedWorkspace({ officers: true, embeddings: true, simulationRuns: true });
    for (const [table, count] of await footprint(workspace.id)) {
      assert.equal(count, 1, `seed should cover app.${table}`);
    }
    assert.equal(await deleteWorkspace(workspace), 'deleted');
    await assertFullyDeleted(workspace);
  });

  void test('leaves every other workspace untouched, including one shared with the same Principal', async () => {
    const doomed = await seedWorkspace({ officers: true, embeddings: true, simulationRuns: true });
    const kept = await seedWorkspace({ officers: true, embeddings: true, simulationRuns: true });
    const keptBefore = await footprint(kept.id);
    const keptAuthBefore = {
      memberships: await prisma.membership.findMany({ where: { workspaceId: kept.id }, orderBy: { id: 'asc' } }),
      invitations: await prisma.invitation.count({ where: { workspaceId: kept.id } }),
      auditLogs: await prisma.auditLog.count({ where: { workspaceId: kept.id } }),
      liveSessions: await prisma.refreshToken.count({ where: { workspaceId: kept.id, revokedAt: null } }),
    };

    assert.equal(await deleteWorkspace(doomed), 'deleted');
    await assertFullyDeleted(doomed);

    assert.deepEqual(await footprint(kept.id), keptBefore);
    assert.ok(await prisma.workspace.findUnique({ where: { id: kept.id } }));
    assert.deepEqual(
      await prisma.membership.findMany({ where: { workspaceId: kept.id }, orderBy: { id: 'asc' } }),
      keptAuthBefore.memberships,
    );
    assert.equal(await prisma.invitation.count({ where: { workspaceId: kept.id } }), keptAuthBefore.invitations);
    assert.equal(await prisma.auditLog.count({ where: { workspaceId: kept.id } }), keptAuthBefore.auditLogs);
    assert.equal(
      await prisma.refreshToken.count({ where: { workspaceId: kept.id, revokedAt: null } }),
      keptAuthBefore.liveSessions,
    );
  });

  void test('a deletion that fails part-way rolls back completely', async () => {
    const workspace = await seedWorkspace({ officers: true, embeddings: true, simulationRuns: true });
    const before = await footprint(workspace.id);
    // A table deleteAppData does not know about, referencing the workspace's member like the app's own
    // (deferred) foreign keys: the deletion can only fail at COMMIT, after every DELETE has run.
    const blocker = `deletion_test_blocker_${randomUUID().replaceAll('-', '')}`;
    await prisma.$executeRawUnsafe(
      `CREATE TABLE app."${blocker}" (id uuid PRIMARY KEY,
         member_id uuid NOT NULL REFERENCES app.members (id) DEFERRABLE INITIALLY DEFERRED)`,
    );
    try {
      await prisma.$executeRawUnsafe(`INSERT INTO app."${blocker}" VALUES ($1::uuid, $2::uuid)`, randomUUID(), workspace.memberId);

      await assert.rejects(deleteWorkspace(workspace));

      const kept = await prisma.workspace.findUnique({ where: { id: workspace.id } });
      assert.ok(kept, 'workspace row is still there');
      assert.notEqual(kept.archivedAt, null, 'still archived');
      assert.deepEqual(await footprint(workspace.id), before, 'app data unchanged');
      assert.equal(await prisma.membership.count({ where: { workspaceId: workspace.id } }), 1, 'membership kept');
      assert.equal(await prisma.invitation.count({ where: { workspaceId: workspace.id } }), 1, 'invitation kept');
      assert.equal(await prisma.auditLog.count({ where: { workspaceId: workspace.id } }), 1, 'audit history kept');
      assert.equal(
        await prisma.refreshToken.count({ where: { workspaceId: workspace.id, revokedAt: null } }),
        1,
        'sessions not revoked',
      );
      const record = await prisma.auditLog.findFirst({
        where: { action: 'workspace.deleted', meta: { path: ['workspaceName'], equals: workspace.slug } },
      });
      assert.equal(record, null, 'no deletion record for a deletion that did not happen');
    } finally {
      await prisma.$executeRawUnsafe(`DROP TABLE app."${blocker}"`);
    }
  });
});
