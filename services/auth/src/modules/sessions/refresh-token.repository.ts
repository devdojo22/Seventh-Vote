import type { Prisma, PrismaClient } from '@prisma/client';
import { insertAuditEntry } from '../audit/audit.repository.js';
import type { AuditEntry } from '../audit/audit.types.js';

export interface NewRefreshToken {
  userId: string;
  workspaceId: string | null;
  sessionId: string;
  tokenHash: string;
  persistent: boolean;
  expiresAt: Date;
  securityVersion: number;
}

export type ConsumeResult =
  | {
      status: 'consumed';
      userId: string;
      workspaceId: string | null;
      sessionId: string;
      persistent: boolean;
      securityVersion: number;
    }
  | { status: 'reused'; userId: string; workspaceId: string | null }
  | { status: 'superseded'; userId: string }

  | { status: 'invalid' };

export interface ClaimedSession {
  sessionId: string;
  persistent: boolean;
  securityVersion: number;
}

/**
 * How long after a refresh rotated a token logging out with it is still taken as that browser's own sign-out (a tab
 * that sent it while another tab's refresh was rotating it). Later it is a cookie the browser no longer holds.
 */
export const LOGOUT_ROTATION_GRACE_MS = 60 * 1000;

/**
 * What logging out with a token did: `ended` its sign-in session; or, for a token rotated away longer ago than
 * LOGOUT_ROTATION_GRACE_MS, `reused`: treated as theft, as in consume, so every session of the user was ended.
 */
export interface RevokedSession {
  status: 'ended' | 'reused';
  userId: string;
  workspaceId: string | null;
}

/** A completed sign-in: its audit entries, and the first-time email verification it may carry. */
export interface SignInRecord {
  login: AuditEntry;
  /** Set when this sign-in also verifies the address; its entry is stored only if the address was unverified. */
  emailVerification: { at: Date; audit: AuditEntry } | null;
}

/** The token that continues a session in another workspace, built from the one it replaces, its entry and result. */
export interface SessionSwitch<T> {
  token: NewRefreshToken;
  audit: AuditEntry;
  result: T;
}

export interface RefreshTokenRepository {
  create(token: NewRefreshToken): Promise<void>;
  /** Stores the sign-in's token, email verification and audit entries in one transaction: all or nothing. */
  createSignIn(token: NewRefreshToken, record: SignInRecord): Promise<void>;
  /**
   * In one transaction: claims the caller's token, stores the token `next` builds from it, and its entry; returns
   * `next`'s result. Null when the token is not the user's, already revoked or expired (nothing changes), or from an
   * older sign-in (it is revoked, and nothing else is stored).
   */
  switchSession<T>(
    tokenHash: string,
    userId: string,
    now: Date,
    next: (claimed: ClaimedSession) => SessionSwitch<T>,
  ): Promise<T | null>;

  consume(tokenHash: string, now: Date): Promise<ConsumeResult>;

  findPersistence(tokenHash: string, userId: string, now: Date): Promise<boolean | null>;
  revoke(tokenHash: string, now: Date): Promise<RevokedSession | null>;
  /** True while the sign-in session still has an unrevoked, unexpired token; access tokens depend on it. */
  isSessionLive(sessionId: string, userId: string, now: Date): Promise<boolean>;
}

async function isCurrentVersionIn(
  tx: Prisma.TransactionClient,
  userId: string,
  securityVersion: number,
): Promise<boolean> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { securityVersion: true } });
  return user?.securityVersion === securityVersion;
}

export class PrismaRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(token: NewRefreshToken): Promise<void> {
    await this.prisma.refreshToken.create({ data: token });
  }

  async createSignIn(token: NewRefreshToken, { login, emailVerification }: SignInRecord): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (emailVerification) {
        const { count } = await tx.user.updateMany({
          where: { id: token.userId, emailVerifiedAt: null },
          data: { emailVerifiedAt: emailVerification.at },
        });
        if (count === 1) await insertAuditEntry(tx, emailVerification.audit);
      }
      await tx.refreshToken.create({ data: token });
      await insertAuditEntry(tx, login);
    });
  }

  switchSession<T>(
    tokenHash: string,
    userId: string,
    now: Date,
    next: (claimed: ClaimedSession) => SessionSwitch<T>,
  ): Promise<T | null> {
    return this.prisma.$transaction(async (tx): Promise<T | null> => {
      const stored = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (stored?.userId !== userId) return null;
      const { count } = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now },
      });
      if (count !== 1) return null;
      // A token from an older sign-in stays revoked, as before, but continues nothing.
      if (!(await isCurrentVersionIn(tx, userId, stored.securityVersion))) return null;
      const { token, audit, result } = next({
        sessionId: stored.sessionId,
        persistent: stored.persistent,
        securityVersion: stored.securityVersion,
      });
      await tx.refreshToken.create({ data: token });
      await insertAuditEntry(tx, audit);
      return result;
    });
  }

  async consume(tokenHash: string, now: Date): Promise<ConsumeResult> {
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored || stored.expiresAt < now) return { status: 'invalid' };

    if (stored.revokedAt === null && !(await this.isCurrentVersion(stored.userId, stored.securityVersion))) {
      await this.prisma.refreshToken.updateMany({ where: { id: stored.id, revokedAt: null }, data: { revokedAt: now } });
      return { status: 'invalid' };
    }

    const { count } =
      stored.revokedAt === null
        ? await this.prisma.refreshToken.updateMany({
            where: { id: stored.id, revokedAt: null },
            data: { revokedAt: now, rotated: true },
          })
        : { count: 0 };

    if (count === 1) {
      return {
        status: 'consumed',
        userId: stored.userId,
        workspaceId: stored.workspaceId,
        sessionId: stored.sessionId,
        persistent: stored.persistent,
        securityVersion: stored.securityVersion,
      };
    }

    const current = await this.prisma.refreshToken.findUnique({ where: { id: stored.id } });
    if (!current?.rotated) return { status: 'invalid' };

    if (stored.revokedAt === null) return { status: 'superseded', userId: stored.userId };

    await this.endEverySession(stored.userId, now);
    return { status: 'reused', userId: stored.userId, workspaceId: stored.workspaceId };
  }

  /**
   * Suspected theft: end every session and move the security version, which also rejects any access token or
   * half-finished sign-in the holder of the stolen token may already have.
   */
  private async endEverySession(userId: string, now: Date): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } }),
      this.prisma.user.update({ where: { id: userId }, data: { securityVersion: { increment: 1 } } }),
    ]);
  }

  private async isCurrentVersion(userId: string, securityVersion: number): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { securityVersion: true } });
    return user?.securityVersion === securityVersion;
  }

  async findPersistence(tokenHash: string, userId: string, now: Date): Promise<boolean | null> {
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (stored?.userId !== userId || stored.revokedAt !== null || stored.expiresAt <= now) return null;
    return stored.persistent;
  }

  async revoke(tokenHash: string, now: Date): Promise<RevokedSession | null> {
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored) return null;
    const session = { sessionId: stored.sessionId, userId: stored.userId, revokedAt: null };
    const rotatedAt = stored.rotated ? stored.revokedAt : null;
    if (rotatedAt !== null && now.getTime() - rotatedAt.getTime() >= LOGOUT_ROTATION_GRACE_MS) {
      // Rotated away a while ago, so whoever presents it is not the browser that holds the session now: the same
      // reuse consume treats as theft. An expired one is ignored, as there.
      if (stored.expiresAt < now) return null;
      const current = await this.prisma.refreshToken.findFirst({ where: session, orderBy: { createdAt: 'desc' } });
      await this.endEverySession(stored.userId, now);
      return { status: 'reused', userId: stored.userId, workspaceId: current?.workspaceId ?? stored.workspaceId };
    }
    // The whole session ends, not just the token presented: a cookie left behind by a workspace switch, or rotated
    // moments ago (a sign-out racing another tab's refresh), must not sign out while the newer token stays usable.
    return this.prisma.$transaction(async (tx): Promise<RevokedSession | null> => {
      const current = await tx.refreshToken.findFirst({ where: session, orderBy: { createdAt: 'desc' } });
      const { count } = await tx.refreshToken.updateMany({ where: session, data: { revokedAt: now } });
      return count > 0
        ? { status: 'ended', userId: stored.userId, workspaceId: current?.workspaceId ?? stored.workspaceId }
        : null;
    });
  }

  async isSessionLive(sessionId: string, userId: string, now: Date): Promise<boolean> {
    const live = await this.prisma.refreshToken.findFirst({
      where: { sessionId, userId, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    return live !== null;
  }
}
