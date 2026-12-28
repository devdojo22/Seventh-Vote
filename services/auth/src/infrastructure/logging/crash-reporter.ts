import type { EmailSender } from '../email/email-sender.js';
import { escapeHtml } from '../email/email-layout.js';

const ERROR_LEVEL = 50;
const QUIET_MS = 10 * 60 * 1000;
const MAX_TEXT_LENGTH = 1000;
const MAX_STACK_LINES = 25;
const CONTEXT_FIELDS = ['job', 'action', 'errorType', 'purpose'] as const;

export interface CrashReport {
  readonly message: string;
  readonly time: string;
  readonly error: { readonly type: string; readonly message: string; readonly stack: string } | null;
  readonly request: { readonly id: string; readonly method: string; readonly path: string } | null;
  readonly context: Readonly<Record<string, string>>;
}

export interface CrashReporterOptions {
  recipients: readonly string[];
  sender: EmailSender;
  origin: string;
  onDeliveryFailure: (error: unknown) => void;
  now?: () => number;
}

const SCRUBS: readonly (readonly [RegExp, string])[] = [
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@'],
  [/([?&#;][\w-]*(?:token|code|key|secret|pass|signature|auth)[\w-]*=)[^&\s#'"]+/gi, '$1[redacted]'],
  [/\bBearer\s+[^\s'"]+/gi, 'Bearer [redacted]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]'],
  [/\b[\w.%+-]+@[\w-]+(?:\.[\w-]+)+\b/g, '[email]'],
  [/\b[A-Za-z0-9_-]{32,}\b/g, '[token]'],
  [/\b\d{6,8}\b/g, '[number]'],
];

export function scrub(text: string): string {
  const cleaned = SCRUBS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
  return cleaned.length > MAX_TEXT_LENGTH * 8 ? `${cleaned.slice(0, MAX_TEXT_LENGTH * 8)}…` : cleaned;
}

function shorten(text: string, max = MAX_TEXT_LENGTH): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function errorOf(entry: Record<string, unknown>): CrashReport['error'] {
  const err = entry['err'];
  if (!isRecord(err)) return null;
  const stackLines = scrub(text(err['stack']) ?? '').split('\n');
  const stack =
    stackLines.length > MAX_STACK_LINES
      ? [...stackLines.slice(0, MAX_STACK_LINES), `… ${String(stackLines.length - MAX_STACK_LINES)} more lines`]
      : stackLines;
  return {
    type: shorten(scrub(text(err['type']) ?? 'Error'), 100),
    message: shorten(scrub(text(err['message']) ?? '')),
    stack: stack.join('\n'),
  };
}

function requestOf(entry: Record<string, unknown>): CrashReport['request'] {
  const req = entry['req'];
  if (!isRecord(req)) return null;
  const url = text(req['url']) ?? '';
  const id = req['id'];
  return {
    id: typeof id === 'string' || typeof id === 'number' ? shorten(String(id), 100) : '',
    method: shorten(text(req['method']) ?? '', 10),
    path: shorten(scrub(url.split(/[?#]/)[0] ?? ''), 200),
  };
}

function contextOf(entry: Record<string, unknown>): Record<string, string> {
  const context: Record<string, string> = {};
  for (const field of CONTEXT_FIELDS) {
    const value = text(entry[field]);
    if (value !== null) context[field] = shorten(scrub(value), 100);
  }
  const delivery = entry['delivery'];
  if (isRecord(delivery)) {
    const parts = Object.entries(delivery)
      .filter((part): part is [string, string | number] => typeof part[1] === 'string' || typeof part[1] === 'number')
      .map(([key, value]) => `${key}=${String(value)}`);
    if (parts.length > 0) context['delivery'] = shorten(scrub(parts.join(', ')), 200);
  }
  return context;
}

export function crashReportFor(line: string): CrashReport | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(entry) || typeof entry['level'] !== 'number' || entry['level'] < ERROR_LEVEL) return null;
  const time = typeof entry['time'] === 'number' ? new Date(entry['time']).toISOString() : new Date().toISOString();
  return {
    message: shorten(scrub(text(entry['msg']) ?? 'error'), 200),
    time,
    error: errorOf(entry),
    request: requestOf(entry),
    context: contextOf(entry),
  };
}

function row(label: string, value: string): string {
  return `<tr><td style="padding:2px 12px 2px 0;color:#666;vertical-align:top">${escapeHtml(label)}</td><td style="padding:2px 0">${escapeHtml(value)}</td></tr>`;
}

export function renderCrashEmail(report: CrashReport, origin: string): { subject: string; html: string } {
  const rows = [
    row('Where', origin),
    row('When (UTC)', report.time),
    ...(report.request === null
      ? []
      : [row('Request', `${report.request.method} ${report.request.path}`), row('Request id', report.request.id)]),
    ...(report.error === null ? [] : [row('Error', `${report.error.type}: ${report.error.message}`)]),
    ...Object.entries(report.context).map(([key, value]) => row(key, value)),
  ];
  const stack =
    report.error === null || report.error.stack === ''
      ? ''
      : `<pre style="font-size:12px;background:#f5f5f5;padding:12px;white-space:pre-wrap">${escapeHtml(report.error.stack)}</pre>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Auth service error</title></head>
<body style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<p><strong>${escapeHtml(report.message)}</strong></p>
<table role="presentation" cellpadding="0" cellspacing="0">${rows.join('')}</table>
${stack}
<p style="color:#666">Only a summary is emailed. The full entry is in the auth service log: search it for the request id or
the time (auth runbook §6). Each kind of error is emailed at most once every 10 minutes.</p>
</body></html>
`;
  return { subject: `[Seventh Vote Auth] ${report.message.replace(/\s+/g, ' ')}`, html };
}

export class CrashReporter {
  private readonly lastSent = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly options: CrashReporterOptions) {
    this.now = options.now ?? Date.now;
  }

  write(line: string): void {
    let email: { subject: string; html: string };
    try {
      const report = crashReportFor(line);
      if (report === null || !this.firstInWindow(report)) return;
      email = renderCrashEmail(report, this.options.origin);
    } catch {
      return;
    }
    this.queue = this.queue.then(() => this.deliver(email));
  }

  whenIdle(): Promise<void> {
    return this.queue;
  }

  private firstInWindow(report: CrashReport): boolean {
    const kind = `${report.message}\u0000${report.error?.type ?? ''}`;
    const now = this.now();
    const last = this.lastSent.get(kind);
    if (last !== undefined && now - last < QUIET_MS) return false;
    this.lastSent.set(kind, now);
    return true;
  }

  private async deliver({ subject, html }: { subject: string; html: string }): Promise<void> {
    for (const to of this.options.recipients) {
      try {
        await this.options.sender.send({ to, subject, html });
      } catch (error) {
        try {
          this.options.onDeliveryFailure(error);
        } catch {
          // Reporting the failure must not break the queue.
        }
      }
    }
  }
}
