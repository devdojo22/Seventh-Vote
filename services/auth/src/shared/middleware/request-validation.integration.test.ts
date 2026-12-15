import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Role, type User } from '@prisma/client';
import type { AuditAction } from '../../modules/audit/audit.types.js';
import { PasswordHasher } from '../../modules/authentication/password-hasher.js';
import {
  BCRYPT_MAX_PASSWORD_BYTES,
  PASSWORD_INPUT_MAX_LENGTH,
} from '../../modules/authentication/authentication.validation.js';
import { OTP_LENGTH } from '../../modules/mfa/email-otp.service.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  randomClientIp,
  signIn,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';

const PASSWORD = 'Original-password-1!';
/** express.json's limit in app.ts. */
const BODY_LIMIT_BYTES = 100 * 1024;

/** What one request sent back: status, the raw text and the parsed JSON body (if it was JSON). */
interface Reply {
  status: number;
  raw: string;
  body: unknown;
}

/**
 * Requests the API must refuse before any work is done: bodies that are too large, not JSON or not the right shape.
 * Every refusal is a JSON error with the right status (never a 500 or an HTML page), carries no internals, and
 * leaves the database as it was.
 */
void describe('request validation over HTTP', { skip: skipWithoutDatabase }, () => {
  let harness: TestHarness;
  let passwordHash: string;

  before(async () => {
    harness = await startTestHarness();
    passwordHash = await new PasswordHasher().hash(PASSWORD);
  });

  after(async () => {
    await harness.close();
  });

  async function send(
    method: string,
    path: string,
    options: { bearer?: string; json?: unknown; raw?: string; contentType?: string } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      'content-type': options.contentType ?? 'application/json',
      'x-forwarded-for': randomClientIp(),
    };
    if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
    const body = options.raw ?? (options.json === undefined ? undefined : JSON.stringify(options.json));
    const response = await fetch(`${harness.baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const raw = await response.text();
    const isJson = (response.headers.get('content-type') ?? '').includes('application/json');
    return {
      status: response.status,
      raw,
      body: isJson && raw !== '' ? JSON.parse(raw) : undefined,
    };
  }

  function field(value: unknown, name: string): unknown {
    if (typeof value !== 'object' || value === null) return undefined;
    const found: unknown = Reflect.get(value, name);
    return found;
  }

  /** The fields zod named in a `validation_failed` reply. */
  function fieldsWithErrors(reply: Reply): string[] {
    const fieldErrors = field(field(reply.body, 'details'), 'fieldErrors');
    return typeof fieldErrors === 'object' && fieldErrors !== null ? Object.keys(fieldErrors) : [];
  }

  /** A clean JSON refusal: the status, the error text, and nothing from inside the server. */
  function assertRefused(reply: Reply, status: number, error: string): void {
    assert.equal(reply.status, status, `expected ${String(status)}, got ${String(reply.status)}: ${reply.raw}`);
    assert.equal(field(reply.body, 'error'), error, `not a JSON error: ${reply.raw}`);
    assert.doesNotMatch(reply.raw, /stack|node_modules|\bat [\w.<>]+ \(|prisma/i, 'no internals in the reply');
  }

  /** A `validation_failed` refusal that names exactly these fields. */
  function assertInvalid(reply: Reply, fields: readonly string[]): void {
    assertRefused(reply, 400, 'Validation failed');
    assert.equal(field(reply.body, 'code'), 'validation_failed');
    assert.deepEqual(fieldsWithErrors(reply).sort(), [...fields].sort());
  }

  function auditCount(userId: string, action?: AuditAction): Promise<number> {
    return harness.prisma.auditLog.count({
      where: { userId, ...(action === undefined ? {} : { action }) },
    });
  }

  function liveTokenCount(userId: string): Promise<number> {
    return harness.prisma.refreshToken.count({
      where: { userId, revokedAt: null },
    });
  }

  async function userWithPassword(): Promise<User> {
    const user = await createTestUser(harness.prisma);
    return harness.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });
  }

  void describe('body size and format', () => {
    void test('a body over the 100 kB limit is refused with 413, before any route runs', async () => {
      const user = await userWithPassword();
      const before = await auditCount(user.id);
      const huge = {
        email: user.email,
        password: PASSWORD,
        padding: 'x'.repeat(BODY_LIMIT_BYTES + 1024),
      };
      assertRefused(await send('POST', '/auth/login', { json: huge }), 413, 'Request body too large');
      // Same on a route behind sign-in: the size is checked before the token is.
      assertRefused(await send('POST', '/auth/password/change', { json: huge }), 413, 'Request body too large');
      assert.equal(await auditCount(user.id), before);
      assert.equal(harness.sentEmails.filter((sent) => sent.to === user.email).length, 0, 'no sign-in code sent');
    });

    void test('a body just under the limit is read, and then refused only for its content', async () => {
      const padding = 'x'.repeat(BODY_LIMIT_BYTES - 200);
      const reply = await send('POST', '/auth/login', {
        json: { email: 'someone@example.com', password: padding },
      });
      assertInvalid(reply, ['password']);
      assert.ok(!reply.raw.includes(padding), 'the submitted password is not echoed back');
    });

    void test('malformed JSON is refused with 400', async () => {
      assertRefused(await send('POST', '/auth/login', { raw: '{"email":' }), 400, 'Malformed JSON body');
      assertRefused(await send('POST', '/auth/login', { raw: 'null' }), 400, 'Malformed JSON body');
      assertRefused(await send('POST', '/auth/logout', { raw: '{oops}' }), 400, 'Malformed JSON body');
    });

    void test('a JSON array, or a body that is not JSON, fails validation', async () => {
      // An array is not an object at all: zod reports that for the whole body, not per field.
      const array = await send('POST', '/auth/login', { json: [] });
      assertInvalid(array, []);
      const formErrors = field(field(array.body, 'details'), 'formErrors');
      assert.ok(Array.isArray(formErrors) && formErrors.length > 0, array.raw);
      const plain = await send('POST', '/auth/login', {
        raw: 'email=a@example.com&password=x',
        contentType: 'text/plain',
      });
      assertInvalid(plain, ['email', 'password']);
    });

    void test('an unknown route or method is a JSON 404, not an HTML page', async () => {
      assertRefused(await send('GET', '/auth/does-not-exist'), 404, 'Not found');
      assertRefused(await send('GET', '/auth/login'), 404, 'Not found');
      assertRefused(await send('DELETE', '/auth/session/workspace'), 404, 'Not found');
    });
  });

  void describe('sign-in', () => {
    void test('login: missing, mistyped and oversized fields are named, and nothing is sent or stored', async () => {
      const user = await userWithPassword();
      assertInvalid(await send('POST', '/auth/login', { json: { email: user.email } }), ['password']);
      assertInvalid(
        await send('POST', '/auth/login', {
          json: { email: 'not-an-email', password: PASSWORD },
        }),
        ['email'],
      );
      assertInvalid(
        await send('POST', '/auth/login', {
          json: { email: user.email, password: PASSWORD, remember: 'yes' },
        }),
        ['remember'],
      );
      assertInvalid(
        await send('POST', '/auth/login', {
          json: { email: 42, password: ['x'] },
        }),
        ['email', 'password'],
      );
      const tooLong = 'p'.repeat(PASSWORD_INPUT_MAX_LENGTH + 1);
      const oversized = await send('POST', '/auth/login', {
        json: { email: user.email, password: tooLong },
      });
      assertInvalid(oversized, ['password']);
      assert.ok(!oversized.raw.includes(tooLong), 'the submitted password is not echoed back');

      assert.equal(harness.sentEmails.filter((sent) => sent.to === user.email).length, 0, 'no sign-in code sent');
      assert.equal(await auditCount(user.id), 0);
    });

    void test('mfa verify: a code of the wrong length or with letters is refused and starts no session', async () => {
      const user = await userWithPassword();
      const login = await send('POST', '/auth/login', {
        json: { email: user.email, password: PASSWORD },
      });
      assert.equal(login.status, 200, login.raw);
      const mfaToken = field(login.body, 'mfaToken');
      if (typeof mfaToken !== 'string') throw new Error(`no mfaToken: ${login.raw}`);

      for (const code of ['1'.repeat(OTP_LENGTH - 2), '1'.repeat(OTP_LENGTH + 1), `${'1'.repeat(OTP_LENGTH - 1)}a`]) {
        assertInvalid(
          await send('POST', '/auth/mfa/verify', {
            bearer: mfaToken,
            json: { code },
          }),
          ['code'],
        );
      }
      assertInvalid(
        await send('POST', '/auth/mfa/verify', {
          bearer: mfaToken,
          json: { code: 12345678 },
        }),
        ['code'],
      );
      assert.equal(await liveTokenCount(user.id), 0);
      assert.equal(await auditCount(user.id, 'auth.login'), 0);
    });

    void test('forgot and reset password: a bad email, token or password is refused before anything is sent', async () => {
      const user = await userWithPassword();
      assertInvalid(
        await send('POST', '/auth/password/forgot', {
          json: { email: 'nobody' },
        }),
        ['email'],
      );
      assertInvalid(await send('POST', '/auth/password/reset', { json: {} }), ['token', 'password', 'confirmPassword']);
      const strong = 'A-new-strong-password-9';
      assertInvalid(
        await send('POST', '/auth/password/reset', {
          json: { token: 'short', password: strong, confirmPassword: strong },
        }),
        ['token'],
      );
      assertInvalid(
        await send('POST', '/auth/password/reset', {
          json: {
            token: 'a'.repeat(43),
            password: strong,
            confirmPassword: `${strong}x`,
          },
        }),
        ['confirmPassword'],
      );
      assert.equal(harness.sentEmails.filter((sent) => sent.to === user.email).length, 0);
      assert.equal(await auditCount(user.id), 0);
    });
  });

  void describe('signed-in requests', () => {
    async function signedInUser() {
      const user = await userWithPassword();
      const workspace = await createTestWorkspace(harness.prisma);
      const membership = await addMember(harness.prisma, user, workspace, Role.PRINCIPAL);
      return {
        user,
        workspace,
        accessToken: await signIn(harness.services, user, membership),
      };
    }

    void test('workspace switch: a workspace id that is not a UUID is refused and the session is kept', async () => {
      const { user, accessToken } = await signedInUser();
      for (const workspaceId of ['abc', 42, null, `${'0'.repeat(8)}-0000-0000-0000-00000000000`]) {
        assertInvalid(
          await send('POST', '/auth/session/workspace', {
            bearer: accessToken,
            json: { workspaceId },
          }),
          ['workspaceId'],
        );
      }
      assert.equal(await auditCount(user.id, 'auth.workspace_switched'), 0);
      assert.equal(await liveTokenCount(user.id), 1);
      assert.equal((await send('GET', '/auth/me/access', { bearer: accessToken })).status, 200);
    });

    void test('password change: weak, mismatched, reused or too-long-for-bcrypt passwords change nothing', async () => {
      const { user, accessToken } = await signedInUser();
      const change = (body: Record<string, unknown>) =>
        send('POST', '/auth/password/change', {
          bearer: accessToken,
          json: body,
        });

      assertInvalid(
        await change({
          currentPassword: PASSWORD,
          newPassword: 'short',
          confirmPassword: 'short',
        }),
        ['newPassword'],
      );
      const strong = 'A-new-strong-password-9';
      assertInvalid(
        await change({
          currentPassword: PASSWORD,
          newPassword: strong,
          confirmPassword: 'different',
        }),
        ['confirmPassword'],
      );
      assertInvalid(
        await change({
          currentPassword: PASSWORD,
          newPassword: PASSWORD,
          confirmPassword: PASSWORD,
        }),
        ['newPassword'],
      );
      // Short enough in characters but over bcrypt's 72 bytes, which bcrypt would silently cut off.
      const multibyte = 'é'.repeat(BCRYPT_MAX_PASSWORD_BYTES / 2 + 1);
      assert.ok(Buffer.byteLength(multibyte, 'utf8') > BCRYPT_MAX_PASSWORD_BYTES);
      assertInvalid(
        await change({
          currentPassword: PASSWORD,
          newPassword: multibyte,
          confirmPassword: multibyte,
        }),
        ['newPassword'],
      );
      assertInvalid(await change({ newPassword: strong, confirmPassword: strong }), ['currentPassword']);

      const stored = await harness.prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      assert.equal(stored.passwordHash, user.passwordHash, 'the password is unchanged');
      assert.equal(stored.securityVersion, user.securityVersion);
      assert.equal(await auditCount(user.id, 'auth.password_changed'), 0);
      assert.equal((await send('GET', '/auth/me/access', { bearer: accessToken })).status, 200);
    });

    void test('a refused body on a signed-in route is still checked for sign-in first', async () => {
      const reply = await send('POST', '/auth/session/workspace', {
        json: { workspaceId: 'abc' },
      });
      assert.equal(reply.status, 401, reply.raw);
    });
  });
});
