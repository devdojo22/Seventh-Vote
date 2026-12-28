import { createApp } from './app.js';
import { ConfigurationError, loadConfig, type AppConfig } from './config/environment.js';
import { createDatabaseHealthCheck, createPrismaRepositories, createServices } from './dependencies.js';
import { createPrismaClient } from './infrastructure/database/prisma.client.js';
import { describeDeliveryError, ResendEmailSender } from './infrastructure/email/email-sender.js';
import { CrashReporter } from './infrastructure/logging/crash-reporter.js';
import { startCleanupJob } from './modules/cleanup/cleanup.job.js';
import { PrismaCleanupRepository } from './modules/cleanup/cleanup.repository.js';
import { createLogger } from './infrastructure/logging/logger.js';

function loadConfigOrExit(): AppConfig {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigurationError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const SHUTDOWN_TIMEOUT_MS = 10_000;

const config = loadConfigOrExit();
const emailSender = new ResendEmailSender(config.email);
const crashReporter =
  config.errorEmails.length === 0
    ? null
    : new CrashReporter({
        recipients: config.errorEmails,
        sender: emailSender,
        origin: `${config.nodeEnv}, ${config.appBaseUrl}`,
        onDeliveryFailure: (error) => {
          logger.warn({ delivery: describeDeliveryError(error) }, 'error email could not be sent');
        },
      });
const logger = createLogger(config.logLevel, crashReporter ?? undefined);
const prisma = createPrismaClient(config.databaseUrl);
const repositories = createPrismaRepositories(prisma);

const app = createApp({
  config,
  logger,
  services: createServices(config, repositories, emailSender),
  checkDatabase: createDatabaseHealthCheck(prisma),
  rateLimitCounters: repositories.loginAttempts,
});

const server = app.listen(config.port, (error?: Error) => {
  if (error) {
    logger.fatal({ err: error }, 'auth service failed to start');
    process.exit(1);
  }
  logger.info({ port: config.port, env: config.nodeEnv }, 'auth service listening');
});

const cleanup = startCleanupJob(new PrismaCleanupRepository(prisma), config.cleanup, logger);

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  cleanup.stop();
  const forceExit = setTimeout(() => {
    logger.error('graceful shutdown timed out');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  server.close((error) => {
    if (error) logger.error({ err: error }, 'error while closing HTTP server');
    void prisma
      .$disconnect()
      .catch((disconnectError: unknown) => {
        logger.error({ err: disconnectError }, 'error while disconnecting from the database');
      })
      .then(() => crashReporter?.whenIdle())
      .finally(() => {
        process.exit(error ? 1 : 0);
      });
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
