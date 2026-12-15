import { randomUUID } from 'node:crypto';
import type { SessionPolicy } from '../../config/environment.js';
import { HttpError } from '../../shared/errors/http-error.js';
import type { SessionResponse } from '../../shared/types/api.types.js';
import { randomToken, sha256 } from '../../shared/utils/hashing.js';
import { AuditWriteError, type AuditService, type RequestContext } from '../audit/audit.service.js';
import type { AuditEntry } from '../audit/audit.types.js';
import type { TokenService } from '../tokens/token.service.js';
import type { MembershipRepository, MembershipScope } from '../workspaces/membership.repository.js';
import type { NewRefreshToken, RefreshTokenRepository } from './refresh-token.repository.js';

export interface IssuedSession {
  body: SessionResponse;
  refreshToken: string;
  cookieMaxAgeMs: number | null;
}

export interface SessionServiceDependencies {
  refreshTokens: RefreshTokenRepository;
  memberships: MembershipRepository;
  tokens: TokenService;
  audit: AuditService;
  policy: SessionPolicy;
  now?: () => Date;
}


export class SessionService {
  private readonly now: () => Date;

  constructor(private readonly deps: SessionServiceDependencies) {
    this.now = deps.now ?? (() => new Date());
  }

  async issue(
    userId: string,
    membership: MembershipScope | null,
    persistent: boolean,
    securityVersion: number,
    sessionId: string = randomUUID(),
  ): Promise<IssuedSession> {
    const { token, session } = this.prepare(userId, membership, persistent, securityVersion, sessionId);
    await this.deps.refreshTokens.create(token);
    return session;
  }

  /**
   * Issues the session of a completed sign-in. Its token, the first-time email verification when `verifyEmail`
   * is set, and their audit entries are stored together: if the entries can't be, there is no session either.
   */
  async signIn(
    userId: string,
    membership: MembershipScope | null,
    persistent: boolean,
    securityVersion: number,
    verifyEmail: boolean,
    context: RequestContext,
  ): Promise<IssuedSession> {
    const { token, session } = this.prepare(userId, membership, persistent, securityVersion, randomUUID());
    await this.deps.refreshTokens.createSignIn(token, {
      login: { action: 'auth.login', userId, workspaceId: token.workspaceId, ip: context.ip },
      emailVerification: verifyEmail
        ? { at: this.now(), audit: { action: 'auth.email_verified', userId, ip: context.ip } }
        : null,
    });
    return session;
  }

  /** The token to store and the session to return, before anything is stored. */
  private prepare(
    userId: string,
    membership: MembershipScope | null,
    persistent: boolean,
    securityVersion: number,
    sessionId: string,
  ): { token: NewRefreshToken; session: IssuedSession } {
    const refreshToken = randomToken();
    const { persistentTtlMs, browserSessionTtlMs } = this.deps.policy;
    const lifetimeMs = persistent ? persistentTtlMs : browserSessionTtlMs;
    const workspaceId = membership?.workspaceId ?? null;
    const role = membership?.role ?? null;
    const accessToken = this.deps.tokens.signAccessToken({ userId, workspaceId, role, securityVersion, sessionId });
    return {
      token: {
        userId,
        workspaceId,
        sessionId,
        tokenHash: sha256(refreshToken),
        persistent,
        expiresAt: new Date(this.now().getTime() + lifetimeMs),
        securityVersion,
      },
      session: {
        body: { accessToken, workspaceId, role },
        refreshToken,
        cookieMaxAgeMs: persistent ? persistentTtlMs : null,
      },
    };
  }

  /**
   * For events whose action must stand even if it can't be recorded: a session that was ended stays ended. The
   * failure is already logged by AuditService.record ("audit write failed"); any other error still propagates.
   */
  private async recordAfterRevocation(context: RequestContext, entry: Omit<AuditEntry, 'ip'>): Promise<void> {
    try {
      await this.deps.audit.record(context, entry);
    } catch (error) {
      if (!(error instanceof AuditWriteError)) throw error;
    }
  }


  async issueInWorkspace(
    userId: string,
    workspaceId: string | null,
    persistent: boolean,
    securityVersion: number,
    sessionId?: string,
  ): Promise<IssuedSession> {
    // Removed from, or archived: the session continues with no active workspace.
    const membership = workspaceId === null ? null : await this.deps.memberships.findActive(userId, workspaceId);
    return this.issue(userId, membership, persistent, securityVersion, sessionId);
  }

  /** Whether the sign-in an access token belongs to has not been ended (logout, removal, theft, expiry). */
  isSessionLive(sessionId: string, userId: string): Promise<boolean> {
    return this.deps.refreshTokens.isSessionLive(sessionId, userId, this.now());
  }


  async refresh(rawToken: string | undefined, context: RequestContext): Promise<IssuedSession> {
    if (rawToken === undefined) throw new HttpError(401, 'No session');
    const result = await this.deps.refreshTokens.consume(sha256(rawToken), this.now());
    switch (result.status) {
      case 'invalid':
        throw new HttpError(401, 'Session expired');
      case 'reused':
        // Every session of the user is already ended; that stands even if the entry can't be stored.
        await this.recordAfterRevocation(context, {
          action: 'auth.refresh_reuse',
          userId: result.userId,
          workspaceId: result.workspaceId,
        });
        throw new HttpError(401, 'Session revoked');
      case 'superseded':

        context.log.info({ userId: result.userId }, 'refresh lost a concurrent rotation of the same token');
        throw new HttpError(409, 'Session was refreshed by another request');
      case 'consumed':
        return this.issueInWorkspace(
          result.userId,
          result.workspaceId,
          result.persistent,
          result.securityVersion,
          result.sessionId,
        );
    }
  }

  async logout(rawToken: string | undefined, context: RequestContext): Promise<void> {
    if (rawToken === undefined) return;
    const revoked = await this.deps.refreshTokens.revoke(sha256(rawToken), this.now());
    if (revoked) {
      // Signing out always succeeds once the session is ended, even if the entry can't be stored. A rotated token
      // ended every session (see RevokedSession) and is recorded as the reuse it is.
      await this.recordAfterRevocation(context, {
        action: revoked.status === 'reused' ? 'auth.refresh_reuse' : 'auth.logout',
        userId: revoked.userId,
        workspaceId: revoked.workspaceId,
      });
    }
  }

  async isLive(rawToken: string, userId: string): Promise<boolean> {
    return (await this.deps.refreshTokens.findPersistence(sha256(rawToken), userId, this.now())) !== null;
  }

  async switchWorkspace(
    userId: string,
    fromWorkspaceId: string | null,
    workspaceId: string,
    rawToken: string | undefined,
    context: RequestContext,
  ): Promise<IssuedSession> {
    if (rawToken === undefined) throw new HttpError(401, 'No session');
    const membership = await this.deps.memberships.findActive(userId, workspaceId);
    if (!membership) throw new HttpError(403, 'Not a member of that workspace, or it is archived');
    // The old token, the new one and the entry are stored together: on any failure the old session continues.
    const session = await this.deps.refreshTokens.switchSession(sha256(rawToken), userId, this.now(), (current) => {
      const next = this.prepare(userId, membership, current.persistent, current.securityVersion, current.sessionId);
      return {
        token: next.token,
        audit: {
          action: 'auth.workspace_switched',
          userId,
          workspaceId,
          ip: context.ip,
          meta: { fromWorkspaceId, toWorkspaceId: workspaceId },
        },
        result: next.session,
      };
    });
    if (!session) throw new HttpError(401, 'Session expired');
    return session;
  }
}
