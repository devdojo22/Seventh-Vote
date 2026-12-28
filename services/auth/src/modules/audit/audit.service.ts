import type { RequestContext } from '../../shared/http/request-context.js';
import { hmacSha256 } from '../../shared/utils/hashing.js';
import type { AuditRepository } from './audit.repository.js';
import type { AuditEntry } from './audit.types.js';

export class AuditWriteError extends Error {
  constructor(readonly action: AuditEntry['action']) {
    super('audit write failed');
    this.name = 'AuditWriteError';
  }
}

export class AuditService {
  constructor(
    private readonly repository: AuditRepository,
    private readonly fingerprintKey: string,
  ) {}

  async record(context: RequestContext, entry: Omit<AuditEntry, 'ip'>): Promise<void> {
    try {
      await this.repository.insert({ ...entry, ip: context.ip });
    } catch (error: unknown) {
      context.log.error(
        { action: entry.action, errorType: error instanceof Error ? error.name : typeof error },
        'audit write failed',
      );
      throw new AuditWriteError(entry.action);
    }
  }

  emailFingerprint(email: string): string {
    return hmacSha256(this.fingerprintKey, `audit-email\n${email}`);
  }
}
