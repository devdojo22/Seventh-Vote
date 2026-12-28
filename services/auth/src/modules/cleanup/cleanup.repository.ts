import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ACCOUNT_CREDENTIAL_WINDOW_MS } from '../../config/rate-limits.js';

export interface CleanupCounts {
  refreshTokens: number;
  passwordResetTokens: number;
  emailOtpChallenges: number;
  invitations: number;
  loginAttempts: number;
}

export interface CleanupRepository {

  run(now: Date): Promise<CleanupCounts | null>;
}

const lockResultSchema = z.array(z.object({ locked: z.boolean() }));
const TRANSACTION_TIMEOUT_MS = 120_000;

export class PrismaCleanupRepository implements CleanupRepository {
  constructor(private readonly prisma: PrismaClient) {}

  run(now: Date): Promise<CleanupCounts | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const [lock] = lockResultSchema.parse(
          await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext('seventh-vote.auth.cleanup')) AS locked`,
        );
        if (!lock?.locked) return null;

        const refreshTokens = await tx.refreshToken.deleteMany({ where: { expiresAt: { lt: now } } });
        const passwordResetTokens = await tx.passwordResetToken.deleteMany({ where: { expiresAt: { lt: now } } });
        const emailOtpChallenges = await tx.emailOtpChallenge.deleteMany({ where: { expiresAt: { lt: now } } });
        const invitations = await tx.invitation.deleteMany({ where: { expiresAt: { lt: now } } });
        const loginAttempts = await tx.loginAttempt.deleteMany({
          where: { windowStartedAt: { lte: new Date(now.getTime() - ACCOUNT_CREDENTIAL_WINDOW_MS) } },
        });

        return {
          refreshTokens: refreshTokens.count,
          passwordResetTokens: passwordResetTokens.count,
          emailOtpChallenges: emailOtpChallenges.count,
          invitations: invitations.count,
          loginAttempts: loginAttempts.count,
        };
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }
}
