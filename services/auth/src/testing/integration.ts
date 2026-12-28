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
import { assertDisposableDatabase } from './test-database.js';

const testDatabaseUrl = process.env['TEST_DATABASE_URL'] ?? '';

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
  assertDisposableDatabase(testDatabaseUrl);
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

export async function signIn(services: Services, user: User, membership: Membership | null = null): Promise<string> {
  const session = await services.sessions.issue(user.id, membership, false, user.securityVersion);
  return session.body.accessToken;
}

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

export function randomClientIp(): string {
  return `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(1, 255))}`;
}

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
