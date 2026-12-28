import type { Request } from 'express';
import type { Logger } from 'pino';

export interface RequestContext {
  ip: string | null;
  log: Logger;
}

export function requestContext(req: Request): RequestContext {
  return { ip: req.ip ?? null, log: req.log };
}
