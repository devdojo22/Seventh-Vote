import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { OtpPurpose, Role } from '@prisma/client';
import { createPrismaClient } from '../../infrastructure/database/prisma.client.js';
import { randomToken, sha256 } from '../../shared/utils/hashing.js';
import {
  createTestUser,
  createTestWorkspace,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';
import { PrismaCleanupRepository } from './cleanup.repository.js';

const NOW = new Date('2000-06-01T12:00:00Z');
const HOUR_MS = 60 * 60 * 1000;
const earlier = (ms: number) => new Date(NOW.getTime() - ms);
const later = (ms: number) => new Date(NOW.getTime() + ms);
const CLEANUP_LOCK = 'seventh-vote.auth.cleanup';

void describe('cleanup sweep (database)', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let cleanup: PrismaCleanupRepository;

  before(async () => {
    harness = await startTestHarness();
    cleanup = new PrismaCleanupRepository(harness.prisma);
    await cleanup.run(NOW);
  });

  after(async () => {
    await harness.close();
  });

  async function seed() {
    const user = await createTestUser(harness.prisma);
    const workspace = await createTestWorkspace(harness.prisma);
    const refreshToken = (expiresAt: Date, revokedAt: Date | null = null) =>
      harness.prisma.refreshToken.create({
        data: {
          userId: user.id,
          sessionId: randomUUID(),
          tokenHash: sha256(randomToken()),
          expiresAt,
          revokedAt,
          createdAt: earlier(48 * HOUR_MS),
        },
      });
    const resetToken = (expiresAt: Date) =>
      harness.prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: sha256(randomToken()), expiresAt, createdAt: earlier(48 * HOUR_MS) },
      });
    const challenge = (expiresAt: Date) =>
      harness.prisma.emailOtpChallenge.create({
        data: {
          userId: user.id,
          purpose: OtpPurpose.LOGIN,
          codeHash: sha256(randomToken()),
          expiresAt,
          createdAt: earlier(48 * HOUR_MS),
        },
      });
    const invitation = (expiresAt: Date) =>
      harness.prisma.invitation.create({
        data: {
          workspaceId: workspace.id,
          email: `cleanup-${randomUUID()}@example.com`,
          role: Role.AFFILIATE,
          tokenHash: sha256(randomToken()),
          expiresAt,
          sentAt: earlier(48 * HOUR_MS),
          createdAt: earlier(48 * HOUR_MS),
        },
      });
    const counter = (windowStartedAt: Date) =>
      harness.prisma.loginAttempt.create({ data: { keyHash: sha256(randomToken()), attempts: 3, windowStartedAt } });

    return {
      expired: {
        refreshTokens: [(await refreshToken(earlier(1000))).id],
        resetToken: (await resetToken(earlier(1000))).id,
        challenge: (await challenge(earlier(1000))).id,
        invitation: (await invitation(earlier(1000))).id,
        counter: (await counter(earlier(31 * 60 * 1000))).keyHash,
      },
      kept: {
        refreshTokens: [
          (await refreshToken(later(HOUR_MS))).id,
          (await refreshToken(later(HOUR_MS), earlier(HOUR_MS))).id,
        ],
        resetToken: (await resetToken(later(HOUR_MS))).id,
        challenge: (await challenge(later(HOUR_MS))).id,
        invitation: (await invitation(later(HOUR_MS))).id,
        counter: (await counter(earlier(60 * 1000))).keyHash,
      },
    };
  }

  async function present(ids: Awaited<ReturnType<typeof seed>>['kept']) {
    const { prisma } = harness;
    return {
      refreshTokens: await prisma.refreshToken.count({ where: { id: { in: ids.refreshTokens } } }),
      passwordResetTokens: await prisma.passwordResetToken.count({ where: { id: ids.resetToken } }),
      emailOtpChallenges: await prisma.emailOtpChallenge.count({ where: { id: ids.challenge } }),
      invitations: await prisma.invitation.count({ where: { id: ids.invitation } }),
      loginAttempts: await prisma.loginAttempt.count({ where: { keyHash: ids.counter } }),
    };
  }

  void test('deletes what has expired, keeps what is live, and reports what it deleted', async () => {
    const rows = await seed();

    const counts = await cleanup.run(NOW);

    assert.deepEqual(counts, {
      refreshTokens: 1,
      passwordResetTokens: 1,
      emailOtpChallenges: 1,
      invitations: 1,
      loginAttempts: 1,
    });
    assert.deepEqual(await present(rows.expired), {
      refreshTokens: 0,
      passwordResetTokens: 0,
      emailOtpChallenges: 0,
      invitations: 0,
      loginAttempts: 0,
    });
    assert.deepEqual(await present(rows.kept), {
      refreshTokens: 2,
      passwordResetTokens: 1,
      emailOtpChallenges: 1,
      invitations: 1,
      loginAttempts: 1,
    });
  });

  void test('while another instance holds the cleanup lock, the sweep is skipped and deletes nothing', async () => {
    const rows = await seed();

    const otherInstance = createPrismaClient(process.env['TEST_DATABASE_URL'] ?? '');
    let skipped: Awaited<ReturnType<PrismaCleanupRepository['run']>>;
    try {
      skipped = await otherInstance.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CLEANUP_LOCK}))`;
        return cleanup.run(NOW);
      });
    } finally {
      await otherInstance.$disconnect();
    }

    assert.equal(skipped, null);
    assert.equal((await present(rows.expired)).refreshTokens, 1, 'the expired rows are still there');
    assert.notEqual(await cleanup.run(NOW), null, 'the lock is released with its transaction');
  });
});
