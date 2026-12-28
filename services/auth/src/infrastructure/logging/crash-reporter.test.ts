import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../../app.js';
import { ConfigurationError, loadConfig } from '../../config/environment.js';
import { createPrismaRepositories, createServices } from '../../dependencies.js';
import { createPrismaClient } from '../database/prisma.client.js';
import type { EmailMessage } from '../email/email-sender.js';
import { CrashReporter, crashReportFor, scrub } from './crash-reporter.js';
import { createLogger } from './logger.js';

const BASE_ENV = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'info',
  JWT_SECRET: 'unit-test-jwt-secret-not-for-real-use-000',
  OTP_HMAC_KEY: 'unit-test-otp-key-not-for-real-use-000000',
  RESEND_API_KEY: 'unused-in-tests',
  EMAIL_FROM_ADDRESS: 'no-reply@example.com',
  APP_BASE_URL: 'http://localhost',
};

function reporterFor(sent: EmailMessage[], options: { now?: () => number; fail?: boolean } = {}) {
  const failures: unknown[] = [];
  const reporter = new CrashReporter({
    recipients: ['alerts@example.com'],
    sender: {
      send: (message) => {
        sent.push(message);
        return options.fail === true ? Promise.reject(new Error('provider down')) : Promise.resolve();
      },
    },
    origin: 'test, http://localhost',
    onDeliveryFailure: (error) => failures.push(error),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { reporter, failures };
}

function errorLine(msg: string, err: { type: string; message: string; stack?: string }, extra = {}): string {
  return JSON.stringify({ level: 50, time: 0, msg, err: { stack: `${err.type}: ${err.message}`, ...err }, ...extra });
}

void describe('a crash in a real request', () => {
  const SECRETS = {
    email: 'victim.person@example.org',
    password: 'Hunter2-Very-Secret!',
    refreshCookie: 'rT0kenValue9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1',
    bearer: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ2aWN0aW0ifQ.c2lnbmF0dXJlLXZhbHVl',
    queryToken: 'linkTokenAbc123linkTokenAbc123linkTokenAbc',
    clientIp: '203.0.113.77',
    dbPassword: 'DbPassw0rdNeverInMail',
  };
  const databaseUrl = `postgresql://dbuser:${SECRETS.dbPassword}@127.0.0.1:1/unused?schema=auth`;
  const sent: EmailMessage[] = [];
  const { reporter } = reporterFor(sent);
  const prisma = createPrismaClient(databaseUrl);
  let server: Server;
  let status = 0;

  before(async () => {
    const config = loadConfig({ ...BASE_ENV, DATABASE_URL: databaseUrl, TRUST_PROXY_HOPS: '1' });
    const repositories = createPrismaRepositories(prisma);
    const app = createApp({
      config,
      logger: createLogger('error', reporter),
      services: createServices(config, repositories, { send: () => Promise.resolve() }),
      checkDatabase: () => Promise.resolve(),
      rateLimitCounters: repositories.loginAttempts,
    });
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => { resolve(listening); });
    });
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${String(address.port)}/auth/login?token=${SECRETS.queryToken}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `sv_refresh=${SECRETS.refreshCookie}`,
        Authorization: `Bearer ${SECRETS.bearer}`,
        'X-Forwarded-For': SECRETS.clientIp,
      },
      body: JSON.stringify({ email: SECRETS.email, password: SECRETS.password }),
    });
    status = response.status;
    await reporter.whenIdle();
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => { resolve(); }));
    await prisma.$disconnect();
  });

  void test('is answered with a 500 and emailed once', () => {
    assert.equal(status, 500);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, 'alerts@example.com');
    assert.match(sent[0].subject, /^\[Seventh Vote Auth\] /);
  });

  void test('the email says where it happened', () => {
    const html = sent[0]?.html ?? '';
    assert.match(html, /POST \/auth\/login/);
    assert.match(html, /Request id/);
  });

  for (const [what, secret] of Object.entries(SECRETS)) {
    void test(`the email does not contain the ${what}`, () => {
      const email = `${sent[0]?.subject ?? ''}\n${sent[0]?.html ?? ''}`;
      assert.ok(email.length > 0);
      assert.ok(!email.includes(secret), `${what} leaked into the error email`);
    });
  }
});

void describe('which log lines are emailed', () => {
  void test('error and fatal lines, not warnings or info', () => {
    assert.equal(crashReportFor(JSON.stringify({ level: 30, msg: 'request completed' })), null);
    assert.equal(crashReportFor(JSON.stringify({ level: 40, msg: 'health check: database unreachable' })), null);
    assert.notEqual(crashReportFor(JSON.stringify({ level: 50, msg: 'audit write failed' })), null);
    assert.notEqual(crashReportFor(JSON.stringify({ level: 60, msg: 'auth service failed to start' })), null);
  });

  void test('a line that is not JSON is ignored, and write never throws', () => {
    const sent: EmailMessage[] = [];
    const { reporter } = reporterFor(sent);
    assert.doesNotThrow(() => { reporter.write('not json {'); });
    assert.doesNotThrow(() => { reporter.write('null'); });
    assert.equal(crashReportFor('[1,2]'), null);
  });

  void test('a background job error is emailed with its job name', async () => {
    const sent: EmailMessage[] = [];
    const { reporter } = reporterFor(sent);
    const logger = createLogger('error', reporter);
    logger.child({ job: 'cleanup' }).error({ err: new Error('lock timeout') }, 'cleanup failed');
    logger.info('not an error');
    await reporter.whenIdle();
    assert.equal(sent.length, 1);
    assert.match(sent[0]?.html ?? '', /cleanup failed/);
    assert.match(sent[0]?.html ?? '', /<td[^>]*>job<\/td><td[^>]*>cleanup<\/td>/);
  });

  void test('only listed context fields are kept: no user, record or request details', () => {
    const report = crashReportFor(
      JSON.stringify({
        level: 50,
        msg: 'verification email could not be sent',
        userId: '5f0c2b1e-0000-4000-8000-000000000001',
        challengeId: 'c-1',
        purpose: 'login',
        delivery: { name: 'EmailProviderError', status: 503 },
        req: { id: 7, method: 'POST', url: '/auth/mfa/resend?x=1#y', headers: { host: 'h' }, remoteAddress: '10.0.0.9' },
      }),
    );
    assert.deepEqual(report?.context, { purpose: 'login', delivery: 'name=EmailProviderError, status=503' });
    assert.deepEqual(report.request, { id: '7', method: 'POST', path: '/auth/mfa/resend' });
  });
});

void describe('scrub', () => {
  const cases: [string, string, string][] = [
    ['an email address', 'Unique constraint failed for jane.doe+x@mail.example.com', 'jane.doe+x@mail.example.com'],
    ['database credentials', "Can't reach postgresql://admin:s3cr3t@db:5432/x", 's3cr3t'],
    ['a bearer token', 'Authorization: Bearer abc.def-ghi', 'abc.def-ghi'],
    ['a JWT', 'bad token eyJhbGciOi.eyJzdWIi.sig_value', 'eyJhbGciOi.eyJzdWIi.sig_value'],
    ['a link token in a URL', 'GET /invite#token=short1 failed', 'short1'],
    ['a token parameter with a longer name', 'GET /x?q=1&access_token=short2', 'short2'],
    ['a long opaque token', 'hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', '9f86d081884c7d659a2f'],
    ['a sign-in code', 'code 482913 rejected', '482913'],
  ];
  for (const [what, input, secret] of cases) {
    void test(`removes ${what}`, () => {
      assert.ok(!scrub(input).includes(secret), scrub(input));
    });
  }

  void test('keeps what is needed to find the bug', () => {
    const stack = 'TypeError: x is undefined\n    at login (/app/dist/modules/authentication/authentication.service.js:42:17)';
    assert.equal(scrub(stack), stack);
    assert.equal(scrub('PrismaClientKnownRequestError'), 'PrismaClientKnownRequestError');
  });
});

void describe('how often', () => {
  void test('one email per kind of error every 10 minutes', async () => {
    let now = 0;
    const sent: EmailMessage[] = [];
    const { reporter } = reporterFor(sent, { now: () => now });
    const crash = errorLine('unhandled error', { type: 'TypeError', message: 'x is undefined' });
    reporter.write(crash);
    reporter.write(crash);
    now = 9 * 60 * 1000;
    reporter.write(crash);
    reporter.write(errorLine('unhandled error', { type: 'RangeError', message: 'other kind' }));
    reporter.write(errorLine('cleanup failed', { type: 'TypeError', message: 'other place' }));
    now = 10 * 60 * 1000;
    reporter.write(crash);
    await reporter.whenIdle();
    assert.deepEqual(
      sent.map((message) => /<strong>([^<]+)<\/strong>[\s\S]*?Error<\/td><td[^>]*>(\w+)/.exec(message.html)?.slice(1)),
      [
        ['unhandled error', 'TypeError'],
        ['unhandled error', 'RangeError'],
        ['cleanup failed', 'TypeError'],
        ['unhandled error', 'TypeError'],
      ],
    );
  });

  void test('a failed email is reported, and later emails still go out', async () => {
    const sent: EmailMessage[] = [];
    const { reporter, failures } = reporterFor(sent, { fail: true });
    reporter.write(errorLine('unhandled error', { type: 'TypeError', message: 'a' }));
    reporter.write(errorLine('cleanup failed', { type: 'TypeError', message: 'b' }));
    await reporter.whenIdle();
    assert.equal(sent.length, 2);
    assert.equal(failures.length, 2);
  });
});

void describe('ERROR_EMAILS', () => {
  const env = { ...BASE_ENV, DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/x?schema=auth' };

  void test('blank or unset: no addresses', () => {
    assert.deepEqual(loadConfig(env).errorEmails, []);
    assert.deepEqual(loadConfig({ ...env, ERROR_EMAILS: '' }).errorEmails, []);
  });

  void test('a comma-separated list, trimmed and lower-cased', () => {
    assert.deepEqual(loadConfig({ ...env, ERROR_EMAILS: ' Ops@Example.com, dev@example.org ,' }).errorEmails, [
      'ops@example.com',
      'dev@example.org',
    ]);
  });

  void test('anything that is not an address stops the service at start-up', () => {
    assert.throws(() => loadConfig({ ...env, ERROR_EMAILS: 'ops@example.com, nobody' }), ConfigurationError);
  });
});
