import type { RequestHandler } from 'express';
import { rateLimit, type IncrementResponse, type Options, type Store } from 'express-rate-limit';
import {
  ACCOUNT_CREDENTIAL_FAILURE_LIMIT,
  ACCOUNT_CREDENTIAL_WINDOW_MS,
  TOO_MANY_REQUESTS_MESSAGE,
} from '../../config/rate-limits.js';
import type { LoginAttemptRepository } from '../../modules/authentication/login-attempt.repository.js';
import type { ErrorResponse } from '../types/api.types.js';
import { sha256 } from '../utils/hashing.js';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const TOO_MANY_REQUESTS: ErrorResponse = { error: TOO_MANY_REQUESTS_MESSAGE };

export const LOGIN_REQUESTS_PER_IP_LIMIT = 30;
export const LOGIN_REQUESTS_NAMESPACE = 'login-all';

const LONGEST_WINDOW_MS = ACCOUNT_CREDENTIAL_WINDOW_MS;

export interface RateLimiters {
  loginByIp: RequestHandler;
  loginFailuresByIp: RequestHandler;
  mfaVerifyFailuresByIp: RequestHandler;
  mfaResendByIp: RequestHandler;
  forgotPasswordByIp: RequestHandler;
  resetPasswordByIp: RequestHandler;
  changePasswordFailuresByIp: RequestHandler;
  invitationByIp: RequestHandler;
  invitationSendByAccount: RequestHandler;

  credentialFailuresByAccount: RequestHandler;
}

class DatabaseRateLimitStore implements Store {
  private windowMs = FIFTEEN_MINUTES_MS;
  readonly prefix: string;

  constructor(
    private readonly counters: LoginAttemptRepository,
    private readonly namespace: string,
  ) {
    this.prefix = `${namespace}:`;
  }

  init(options: Options): void {
    if (options.windowMs > LONGEST_WINDOW_MS) {
      throw new Error(`rate limiter "${this.namespace}" window exceeds the cleanup window`);
    }
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<IncrementResponse> {
    const { attempts, windowStartedAt } = await this.counters.hit(this.hash(key), new Date(), this.windowMs);
    return { totalHits: attempts, resetTime: new Date(windowStartedAt.getTime() + this.windowMs) };
  }

  async decrement(key: string): Promise<void> {
    await this.counters.undo(this.hash(key));
  }

  async resetKey(key: string): Promise<void> {
    await this.counters.clear(this.hash(key));
  }

  private hash(key: string): string {
    return rateLimitKeyHash(this.namespace, key);
  }
}

export function rateLimitKeyHash(namespace: string, key: string): string {
  return sha256(`rate-limit\n${namespace}\n${key}`);
}

export function createRateLimiters(counters: LoginAttemptRepository): RateLimiters {
  const perIp = (namespace: string, limit: number, { failuresOnly }: { failuresOnly: boolean }): RequestHandler =>
    rateLimit({
      windowMs: FIFTEEN_MINUTES_MS,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skipSuccessfulRequests: failuresOnly,
      message: TOO_MANY_REQUESTS,
      store: new DatabaseRateLimitStore(counters, namespace),
    });

  return {
    loginByIp: perIp(LOGIN_REQUESTS_NAMESPACE, LOGIN_REQUESTS_PER_IP_LIMIT, { failuresOnly: false }),
    loginFailuresByIp: perIp('login', 10, { failuresOnly: true }),
    mfaVerifyFailuresByIp: perIp('mfa-verify', 10, { failuresOnly: true }),
    mfaResendByIp: perIp('mfa-resend', 10, { failuresOnly: false }),
    forgotPasswordByIp: perIp('forgot-password', 5, { failuresOnly: false }),
    resetPasswordByIp: perIp('reset-password', 10, { failuresOnly: false }),
    changePasswordFailuresByIp: perIp('change-password', 10, { failuresOnly: true }),
    invitationByIp: perIp('invitation', 20, { failuresOnly: false }),
    invitationSendByAccount: rateLimit({
      windowMs: FIFTEEN_MINUTES_MS,
      limit: 30,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: TOO_MANY_REQUESTS,
      keyGenerator: (req) => `invite:${req.auth?.sub ?? 'anonymous'}`,
      store: new DatabaseRateLimitStore(counters, 'invitation-send'),
    }),
    credentialFailuresByAccount: rateLimit({
      windowMs: ACCOUNT_CREDENTIAL_WINDOW_MS,
      limit: ACCOUNT_CREDENTIAL_FAILURE_LIMIT,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skipSuccessfulRequests: true,
      message: TOO_MANY_REQUESTS,
      keyGenerator: (req) => `account:${req.auth?.sub ?? 'anonymous'}`,
      store: new DatabaseRateLimitStore(counters, 'credential-failures'),
    }),
  };
}
