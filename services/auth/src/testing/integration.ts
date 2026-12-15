import { randomInt, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Membership, PrismaClient, Role, User, Workspace } from '@prisma/client';
import { pino } from 'pino';
import { createApp } from '../app.js';
import { loadConfig } from '../config/environment.js';
import {
  createDatabaseHealthCheck,
  createPrismaRepositories,
  createServices,
  type Services,
} from '../dependencies.js';
import { createPrismaClient } from '../infrastructure/database/prisma.client.js';
import type { EmailMessage } from '../infrastructure/email/email-sender.js';

const testDatabaseUrl = process.env['TEST_DATABASE_URL'] ?? '';

/** `skip` option for node:test: a reason string when no test database is configured. */
export const skipWithoutDatabase: string | false =
  testDatabaseUrl === '' ? 'set TEST_DATABASE_URL to a disposable database migrated by both services' : false;

export interface TestHarness {
  prisma: PrismaClient;
  services: Services;
  baseUrl: string;
  sentEmails: readonly EmailMessage[];
  close(): Promise<void>;
}

export async function startTestHarness(): Promise<TestHarness> {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl,
    JWT_SECRET: 'integration-test-jwt-secret-not-for-real-use',
    OTP_HMAC_KEY: 'integration-test-otp-key-not-for-real-use-',
    RESEND_API_KEY: 'unused-in-tests',
    EMAIL_FROM_ADDRESS: 'no-reply@example.com',
    APP_BASE_URL: 'http://localhost',
  });
  const prisma = createPrismaClient(config.databaseUrl);
  const repositories = createPrismaRepositories(prisma);
  const sentEmails: EmailMessage[] = [];
  const services = createServices(config, repositories, {
    send: (message) => {
      sentEmails.push(message);
      return Promise.resolve();
    },
  });
  const app = createApp({
    config,
    logger: pino({ level: 'silent' }),
    services,
    checkDatabase: createDatabaseHealthCheck(prisma),
    rateLimitCounters: repositories.loginAttempts,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('test server has no TCP address');
  return {
    prisma,
    services,
    baseUrl: `http://127.0.0.1:${address.port}`,
    sentEmails,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      await prisma.$disconnect();
    },
  };
}

export function createTestUser(prisma: PrismaClient, isSuperAdmin = false): Promise<User> {
  return prisma.user.create({
    data: {
      email: `test-${randomUUID()}@example.com`,
      firstName: 'Test',
      lastName: 'User',
      passwordHash: 'not-a-real-hash',
      emailVerifiedAt: new Date(),
      isSuperAdmin,
    },
  });
}

export function createTestWorkspace(prisma: PrismaClient, archived = false): Promise<Workspace> {
  const slug = `test-${randomUUID()}`;
  return prisma.workspace.create({ data: { name: `Test ${slug}`, slug, archivedAt: archived ? new Date() : null } });
}

export function addMember(prisma: PrismaClient, user: User, workspace: Workspace, role: Role): Promise<Membership> {
  return prisma.membership.create({ data: { userId: user.id, workspaceId: workspace.id, role } });
}

/** A live session for `user`, signed like a real sign-in (in `membership`'s workspace, if given): its access token. */
export async function signIn(services: Services, user: User, membership: Membership | null = null): Promise<string> {
  const session = await services.sessions.issue(user.id, membership, false, user.securityVersion);
  return session.body.accessToken;
}

/**
 * Makes every audit insert for this one user fail while `run` runs, so an action that stores its entry with it must
 * roll back. Scoped by user id, so tests running at the same time are unaffected; removed in `finally`.
 */
export async function withFailingAuditForUser(
  prisma: PrismaClient,
  userId: string,
  run: () => Promise<void>,
): Promise<void> {
  const suffix = userId.replaceAll('-', '');
  const fn = `auth.test_reject_user_audit_${suffix}`;
  const trigger = `test_reject_user_audit_${suffix}`;
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.user_id = '${userId}'::uuid THEN RAISE EXCEPTION 'audit store unavailable (test)'; END IF;
      RETURN NEW;
    END $$`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER ${trigger} BEFORE INSERT ON auth.audit_log FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
  );
  try {
    await run();
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON auth.audit_log`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);
  }
}

/**
 * A client address for one request, sent as X-Forwarded-For (the app trusts one proxy hop). The rate limiters count
 * per address in the shared database, so tests that sign in or fail on purpose use fresh addresses and never fill
 * the limits other test files, or a rerun, depend on.
 */
export function randomClientIp(): string {
  return `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(1, 255))}`;
}

/** The invitation token from the last invitation email sent to `email`. */
export function invitationTokenSentTo(harness: TestHarness, email: string): string {
  const message = harness.sentEmails.findLast((sent) => sent.to === email);
  const token = message === undefined ? undefined : /#token=([A-Za-z0-9_-]+)/.exec(message.html)?.[1];
  if (token === undefined) throw new Error(`no invitation email was sent to ${email}`);
  return token;
}

export function callApi(
  harness: TestHarness,
  method: string,
  path: string,
  accessToken: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`${harness.baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Ids of the app-schema rows seeded for one workspace by {@link seedAppData}. */
export interface SeededAppData {
  memberId: string;
  dossierId: string;
  versionId: string;
}

export interface AppDataParts {
  officers?: boolean;
  embeddings?: boolean;
  simulationRuns?: boolean;
}

const EMBEDDING_DIMENSIONS = 384;

export async function seedAppData(
  prisma: PrismaClient,
  workspaceId: string,
  parts: AppDataParts = {},
): Promise<SeededAppData> {
  const memberId = randomUUID();
  const dossierId = randomUUID();
  const versionId = randomUUID();
  const actor = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO app.members (id, workspace_id, name, initials, district, leadership_role, photo_url, created_by,
        created_at, updated_at, took_office, slug)
      VALUES (${memberId}::uuid, ${workspaceId}::uuid, 'Test Member', 'TM', 'District 1', '', '', ${actor}::uuid,
        now(), now(), '', ${`member-${memberId}`})`;
    await tx.$executeRaw`
      INSERT INTO app.dossiers (id, workspace_id, member_id, current_version_id, created_at, updated_at)
      VALUES (${dossierId}::uuid, ${workspaceId}::uuid, ${memberId}::uuid, NULL, now(), now())`;
    await tx.$executeRaw`
      INSERT INTO app.dossier_versions (id, dossier_id, version_no, status, change_note, created_by, created_at,
        profile, political_style, committees, issue_positions, voice_description, voting_bloc, opposition_triggers,
        persuasion_levers, data_gaps, district, initials, leadership_role, mayor_alignment, name, took_office,
        voice_example, political_archetype)
      VALUES (${versionId}::uuid, ${dossierId}::uuid, 1, 'approved', '', ${actor}::uuid, now(), '', '', '[]', '[]',
        '', '', '[]', '[]', '[]', 'District 1', 'TM', '', '{}', 'Test Member', '', '{}', '')`;
    await tx.$executeRaw`UPDATE app.dossiers SET current_version_id = ${versionId}::uuid WHERE id = ${dossierId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO app.key_records (id, lineage_id, position, title, record_type, outcome, description, source_url,
        date_precision, date_text, version_id, source_name)
      VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, 0, 'Record', 'vote', 'yes', '', 'https://example.com',
        'day', '2026-10-20', ${versionId}::uuid, 'Minutes')`;
    await tx.$executeRaw`
      INSERT INTO app.voice_quotes (id, lineage_id, position, text, source_url, version_id, context, source_name,
        verbatim)
      VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, 0, 'Quote', 'https://example.com', ${versionId}::uuid,
        '', 'Video', true)`;
    await tx.$executeRaw`
      INSERT INTO app.review_status_changes (id, from_status, to_status, changed_by, changed_at, version_id, note,
        self_approved)
      VALUES (${randomUUID()}::uuid, 'draft', 'approved', ${actor}::uuid, now(), ${versionId}::uuid, '', false)`;
    await tx.$executeRaw`
      INSERT INTO app.dossier_archive_events (id, action, performed_by, performed_at, dossier_id)
      VALUES (${randomUUID()}::uuid, 'restored', ${actor}::uuid, now(), ${dossierId}::uuid)`;
    if (parts.officers === true) {
      await tx.$executeRaw`
        INSERT INTO app.council_officers (id, workspace_id, member_id, office, title, source_label, source_url,
          created_by, created_at, updated_at)
        VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${memberId}::uuid, 'chair', 'Chair', 'Minutes',
          'https://example.com', ${actor}::uuid, now(), now())`;
    }
    if (parts.embeddings === true) {
      const vector = `[${new Array<number>(EMBEDDING_DIMENSIONS).fill(0.01).join(',')}]`;
      await tx.$executeRaw`
        INSERT INTO app.dossier_embeddings (id, workspace_id, member_id, dossier_version_id, kind, source_id, text,
          source_name, source_url, embedding)
        VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${memberId}::uuid, ${versionId}::uuid, 'profile', 'p',
          'Profile text', 'Dossier', '', ${vector}::public.vector)`;
    }
    if (parts.simulationRuns === true) {
      await tx.$executeRaw`
        INSERT INTO app.simulation_runs (id, workspace_id, run_by, created_at, agenda, status, error, answers)
        VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${actor}::uuid, now(), '{}', 'done', '', '[]')`;
    }
  });
  return { memberId, dossierId, versionId };
}

/** Rows that belong to one workspace, per table, across both schemas. */
export type WorkspaceRowCounts = Record<string, number>;

export async function countWorkspaceRows(prisma: PrismaClient, workspaceId: string): Promise<WorkspaceRowCounts> {
  const [row] = await prisma.$queryRaw<WorkspaceRowCounts[]>`
    WITH d AS (SELECT id FROM app.dossiers WHERE workspace_id = ${workspaceId}::uuid),
         v AS (SELECT id FROM app.dossier_versions WHERE dossier_id IN (SELECT id FROM d))
    SELECT
      (SELECT count(*) FROM auth.workspaces WHERE id = ${workspaceId}::uuid)::int AS workspaces,
      (SELECT count(*) FROM auth.memberships WHERE workspace_id = ${workspaceId}::uuid)::int AS memberships,
      (SELECT count(*) FROM auth.invitations WHERE workspace_id = ${workspaceId}::uuid)::int AS invitations,
      (SELECT count(*) FROM auth.refresh_tokens WHERE workspace_id = ${workspaceId}::uuid)::int AS refresh_tokens,
      (SELECT count(*) FROM auth.audit_log WHERE workspace_id = ${workspaceId}::uuid)::int AS audit_log,
      (SELECT count(*) FROM app.members WHERE workspace_id = ${workspaceId}::uuid)::int AS members,
      (SELECT count(*) FROM d)::int AS dossiers,
      (SELECT count(*) FROM v)::int AS dossier_versions,
      (SELECT count(*) FROM app.key_records WHERE version_id IN (SELECT id FROM v))::int AS key_records,
      (SELECT count(*) FROM app.voice_quotes WHERE version_id IN (SELECT id FROM v))::int AS voice_quotes,
      (SELECT count(*) FROM app.review_status_changes WHERE version_id IN (SELECT id FROM v))::int
        AS review_status_changes,
      (SELECT count(*) FROM app.dossier_archive_events WHERE dossier_id IN (SELECT id FROM d))::int
        AS dossier_archive_events,
      (SELECT count(*) FROM app.council_officers WHERE workspace_id = ${workspaceId}::uuid)::int AS council_officers,
      (SELECT count(*) FROM app.dossier_embeddings WHERE workspace_id = ${workspaceId}::uuid)::int
        AS dossier_embeddings,
      (SELECT count(*) FROM app.simulation_runs WHERE workspace_id = ${workspaceId}::uuid)::int AS simulation_runs`;
  if (!row) throw new Error('row count query returned nothing');
  return row;
}

/** Every count in `counts` is zero. */
export function nothingLeft(counts: WorkspaceRowCounts): boolean {
  return Object.values(counts).every((count) => count === 0);
}
