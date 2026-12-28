import type { Server } from 'node:http';
import { pino } from 'pino';
import { createApp } from '../app.js';
import { loadConfig } from '../config/environment.js';
import { createDatabaseHealthCheck, createPrismaRepositories, createServices } from '../dependencies.js';
import { createPrismaClient } from '../infrastructure/database/prisma.client.js';
import type { EmailMessage } from '../infrastructure/email/email-sender.js';
import type { TestHarness } from './integration.js';
import { assertDisposableDatabase } from './test-database.js';

const testDatabaseUrl = process.env['TEST_DATABASE_URL'] ?? '';

export function connectionRefused(): Error {
  return new Error('fetch failed', { cause: { code: 'ECONNREFUSED' } });
}

export function deliveryTimedOut(): Error {
  const error = new Error('The operation was aborted due to timeout');
  error.name = 'TimeoutError';
  return error;
}

export interface EmailOutageHarness extends TestHarness {
  failEmailTo(address: string, error: Error): void;
  restoreEmailTo(address: string): void;
  failedEmails: readonly EmailMessage[];
}

export async function startEmailOutageHarness(): Promise<EmailOutageHarness> {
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
  const failedEmails: EmailMessage[] = [];
  const failing = new Map<string, Error>();
  const services = createServices(config, repositories, {
    send: (message) => {
      const error = failing.get(message.to);
      if (error !== undefined) {
        failedEmails.push(message);
        return Promise.reject(error);
      }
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
    failedEmails,
    failEmailTo: (recipient, error) => {
      failing.set(recipient, error);
    },
    restoreEmailTo: (recipient) => {
      failing.delete(recipient);
    },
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
