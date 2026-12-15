import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Role, type User, type Workspace } from '@prisma/client';
import type { AuditAction } from '../audit/audit.types.js';
import { PasswordHasher } from '../authentication/password-hasher.js';
import { OTP_LENGTH } from '../mfa/email-otp.service.js';
import {
  addMember,
  createTestUser,
  createTestWorkspace,
  randomClientIp,
  skipWithoutDatabase,
  startTestHarness,
  type TestHarness,
} from '../../testing/integration.js';
import { REFRESH_COOKIE_NAME } from './session.cookie.js';

const PASSWORD = 'Original-password-1!';
const NEW_PASSWORD = 'Replacement-password-2!';

interface SessionBody {
  accessToken: string;
  workspaceId: string | null;
  role: string | null;
}

/** What one request sent back: status, parsed JSON body (if any) and the refresh cookie it set, if it set one. */
interface Reply {
  status: number;
  body: unknown;
  setCookie: string | undefined;
}

/**
 * The browser's whole sign-in session over real HTTP: the refresh token only ever travels in the `sv_refresh`
 * cookie, exactly as the frontend sends it, and every step is checked against what the database then holds.
 */
void describe('session flow over HTTP', { skip: skipWithoutDatabase }, () => {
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
    options: { bearer?: string; cookie?: string; body?: unknown } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-forwarded-for': randomClientIp(),
    };
    if (options.bearer !== undefined) headers['authorization'] = `Bearer ${options.bearer}`;
    if (options.cookie !== undefined) headers['cookie'] = `${REFRESH_COOKIE_NAME}=${options.cookie}`;
    const response = await fetch(`${harness.baseUrl}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    const setCookie = response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${REFRESH_COOKIE_NAME}=`));
    return {
      status: response.status,
      body: text === '' ? undefined : JSON.parse(text),
      setCookie,
    };
  }

  /** The token value a Set-Cookie header carries for `sv_refresh`. */
  function cookieValue(setCookie: string | undefined): string {
    const value = setCookie === undefined ? undefined : /^sv_refresh=([^;]*)/.exec(setCookie)?.[1];
    if (value === undefined || value === '') throw new Error(`no refresh cookie was set: ${String(setCookie)}`);
    return decodeURIComponent(value);
  }

  function field(reply: Reply, name: string): unknown {
    const body = reply.body;
    if (typeof body !== 'object' || body === null) return undefined;
    const value: unknown = Reflect.get(body, name);
    return value;
  }

  /** A string the reply's body must carry. */
  function text(reply: Reply, name: string): string {
    const value = field(reply, name);
    if (typeof value !== 'string') throw new Error(`no string "${name}" in ${JSON.stringify(reply.body)}`);
    return value;
  }

  function textOrNull(reply: Reply, name: string): string | null {
    const value = field(reply, name);
    return typeof value === 'string' ? value : null;
  }

  function sessionBody(reply: Reply): SessionBody {
    return {
      accessToken: text(reply, 'accessToken'),
      workspaceId: textOrNull(reply, 'workspaceId'),
      role: textOrNull(reply, 'role'),
    };
  }

  function lastCodeSentTo(email: string): string {
    const message = harness.sentEmails.findLast((sent) => sent.to === email);
    const code =
      message === undefined ? undefined : new RegExp(`>\\s*(\\d{${String(OTP_LENGTH)}})\\s*<`).exec(message.html)?.[1];
    if (code === undefined) throw new Error(`no verification code was sent to ${email}`);
    return code;
  }

  function entries(userId: string, action: AuditAction) {
    return harness.prisma.auditLog.findMany({
      where: { userId, action },
      orderBy: { createdAt: 'asc' },
    });
  }

  function liveTokens(userId: string) {
    return harness.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null },
    });
  }

  async function userInTwoWorkspaces(): Promise<{
    user: User;
    first: Workspace;
    second: Workspace;
  }> {
    const created = await createTestUser(harness.prisma);
    const user = await harness.prisma.user.update({
      where: { id: created.id },
      data: { passwordHash },
    });
    const first = await createTestWorkspace(harness.prisma);
    const second = await createTestWorkspace(harness.prisma);
    await addMember(harness.prisma, user, first, Role.PRINCIPAL);
    await addMember(harness.prisma, user, second, Role.AFFILIATE);
    return { user, first, second };
  }

  /** Password, then the emailed code, as the sign-in page does it: the session it ends with. */
  async function signInOverHttp(email: string, password: string): Promise<{ session: SessionBody; refresh: string }> {
    const login = await send('POST', '/auth/login', {
      body: { email, password, remember: false },
    });
    assert.equal(login.status, 200, `login: ${JSON.stringify(login.body)}`);
    assert.equal(field(login, 'mfaRequired'), true);
    assert.equal(login.setCookie, undefined, 'no session before the code is checked');
    const verify = await send('POST', '/auth/mfa/verify', {
      bearer: text(login, 'mfaToken'),
      body: { code: lastCodeSentTo(email) },
    });
    assert.equal(verify.status, 200, `mfa verify: ${JSON.stringify(verify.body)}`);
    return {
      session: sessionBody(verify),
      refresh: cookieValue(verify.setCookie),
    };
  }

  void test('sign-in, refresh, workspace switch, password change and logout all work through the cookie', async () => {
    const { user, first, second } = await userInTwoWorkspaces();

    // 1. Sign in: password, then the emailed code. The refresh cookie is httpOnly, strict and scoped to /auth.
    const login = await send('POST', '/auth/login', {
      body: { email: user.email, password: PASSWORD, remember: false },
    });
    assert.equal(login.status, 200);
    const verify = await send('POST', '/auth/mfa/verify', {
      bearer: text(login, 'mfaToken'),
      body: { code: lastCodeSentTo(user.email) },
    });
    assert.equal(verify.status, 200, `mfa verify: ${JSON.stringify(verify.body)}`);
    const cookie = verify.setCookie ?? '';
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.match(cookie, /Path=\/auth/);
    assert.doesNotMatch(cookie, /Max-Age|Expires/i, 'without "remember me" the cookie ends with the browser');
    const signedIn = sessionBody(verify);
    assert.ok([first.id, second.id].includes(signedIn.workspaceId ?? ''), 'signed into one of the workspaces');
    let refresh = cookieValue(verify.setCookie);
    assert.equal((await entries(user.id, 'auth.login')).length, 1);

    const me = await send('GET', '/auth/me/access', {
      bearer: signedIn.accessToken,
    });
    assert.equal(me.status, 200);

    // 2. Refresh: the cookie is rotated and the new access token works.
    const refreshed = await send('POST', '/auth/refresh', { cookie: refresh });
    assert.equal(refreshed.status, 200, `refresh: ${JSON.stringify(refreshed.body)}`);
    const afterRefresh = sessionBody(refreshed);
    const rotated = cookieValue(refreshed.setCookie);
    assert.notEqual(rotated, refresh, 'refresh rotates the cookie');
    assert.equal(afterRefresh.workspaceId, signedIn.workspaceId);
    refresh = rotated;
    assert.equal(
      (
        await send('GET', '/auth/me/access', {
          bearer: afterRefresh.accessToken,
        })
      ).status,
      200,
    );
    assert.equal((await liveTokens(user.id)).length, 1, 'one live refresh token per session');

    // 3. Switch workspace: a new session in the other workspace; the old refresh token is ended.
    const target = signedIn.workspaceId === first.id ? second : first;
    const switched = await send('POST', '/auth/session/workspace', {
      bearer: afterRefresh.accessToken,
      cookie: refresh,
      body: { workspaceId: target.id },
    });
    assert.equal(switched.status, 200, `switch: ${JSON.stringify(switched.body)}`);
    const inTarget = sessionBody(switched);
    assert.equal(inTarget.workspaceId, target.id);
    assert.equal(inTarget.role, target.id === first.id ? Role.PRINCIPAL : Role.AFFILIATE);
    const beforeSwitch = refresh;
    refresh = cookieValue(switched.setCookie);
    assert.notEqual(refresh, beforeSwitch);
    const switchEntries = await entries(user.id, 'auth.workspace_switched');
    assert.equal(switchEntries.length, 1);
    assert.equal(switchEntries[0]?.workspaceId, target.id);
    assert.equal((await liveTokens(user.id)).length, 1, 'the switched-from refresh token is revoked');

    // 4. Change password: a fresh session; every older access token stops working.
    const changed = await send('POST', '/auth/password/change', {
      bearer: inTarget.accessToken,
      cookie: refresh,
      body: {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      },
    });
    assert.equal(changed.status, 200, `password change: ${JSON.stringify(changed.body)}`);
    const afterChange = sessionBody(changed);
    const beforeChange = refresh;
    refresh = cookieValue(changed.setCookie);
    assert.notEqual(refresh, beforeChange);
    assert.equal((await entries(user.id, 'auth.password_changed')).length, 1);
    assert.equal((await send('GET', '/auth/me/access', { bearer: inTarget.accessToken })).status, 401);
    assert.equal(
      (
        await send('GET', '/auth/me/access', {
          bearer: afterChange.accessToken,
        })
      ).status,
      200,
    );
    assert.equal((await send('POST', '/auth/refresh', { cookie: beforeChange })).status, 401);

    // 5. Log out: 204, the cookie is cleared, and neither the access token nor the refresh cookie works after.
    const logout = await send('POST', '/auth/logout', { cookie: refresh });
    assert.equal(logout.status, 204);
    assert.match(logout.setCookie ?? '', /^sv_refresh=;/, 'logout clears the cookie');
    assert.match(logout.setCookie ?? '', /Expires=Thu, 01 Jan 1970/);
    assert.equal((await entries(user.id, 'auth.logout')).length, 1);
    assert.equal(
      (
        await send('GET', '/auth/me/access', {
          bearer: afterChange.accessToken,
        })
      ).status,
      401,
    );
    assert.equal((await send('POST', '/auth/refresh', { cookie: refresh })).status, 401);
    assert.equal((await liveTokens(user.id)).length, 0);

    // 6. Only the new password signs in now.
    const oldPassword = await send('POST', '/auth/login', {
      body: { email: user.email, password: PASSWORD, remember: false },
    });
    assert.equal(oldPassword.status, 401);
    const again = await signInOverHttp(user.email, NEW_PASSWORD);
    assert.equal(
      (
        await send('GET', '/auth/me/access', {
          bearer: again.session.accessToken,
        })
      ).status,
      200,
    );
    assert.equal((await entries(user.id, 'auth.login')).length, 2);
  });

  void test('"remember me" gives the refresh cookie a lifetime', async () => {
    const { user } = await userInTwoWorkspaces();
    const login = await send('POST', '/auth/login', {
      body: { email: user.email, password: PASSWORD, remember: true },
    });
    assert.equal(login.status, 200);
    const verify = await send('POST', '/auth/mfa/verify', {
      bearer: text(login, 'mfaToken'),
      body: { code: lastCodeSentTo(user.email) },
    });
    assert.equal(verify.status, 200);
    assert.match(verify.setCookie ?? '', /Max-Age=\d+/);
    const refreshed = await send('POST', '/auth/refresh', {
      cookie: cookieValue(verify.setCookie),
    });
    assert.equal(refreshed.status, 200);
    assert.match(refreshed.setCookie ?? '', /Max-Age=\d+/, 'a remembered session stays remembered after refresh');
  });

  void test('a wrong code sets no cookie and starts no session', async () => {
    const { user } = await userInTwoWorkspaces();
    const login = await send('POST', '/auth/login', {
      body: { email: user.email, password: PASSWORD, remember: false },
    });
    const real = lastCodeSentTo(user.email);
    const wrong = real === '0'.repeat(OTP_LENGTH) ? '1'.repeat(OTP_LENGTH) : '0'.repeat(OTP_LENGTH);
    const verify = await send('POST', '/auth/mfa/verify', {
      bearer: text(login, 'mfaToken'),
      body: { code: wrong },
    });
    assert.equal(verify.status, 401);
    assert.equal(verify.setCookie, undefined);
    assert.equal((await liveTokens(user.id)).length, 0);
    assert.equal((await entries(user.id, 'auth.login')).length, 0);
  });

  void test('replaying a rotated refresh cookie ends every session of the user', async () => {
    const { user } = await userInTwoWorkspaces();
    const { refresh: stolen } = await signInOverHttp(user.email, PASSWORD);
    const other = await signInOverHttp(user.email, PASSWORD);

    const refreshed = await send('POST', '/auth/refresh', { cookie: stolen });
    assert.equal(refreshed.status, 200);
    const current = sessionBody(refreshed);
    const currentRefresh = cookieValue(refreshed.setCookie);

    const replay = await send('POST', '/auth/refresh', { cookie: stolen });
    assert.equal(replay.status, 401);
    assert.equal((await entries(user.id, 'auth.refresh_reuse')).length, 1);
    assert.equal((await liveTokens(user.id)).length, 0);
    assert.equal((await send('POST', '/auth/refresh', { cookie: currentRefresh })).status, 401);
    assert.equal((await send('GET', '/auth/me/access', { bearer: current.accessToken })).status, 401);
    assert.equal(
      (
        await send('GET', '/auth/me/access', {
          bearer: other.session.accessToken,
        })
      ).status,
      401,
    );
  });

  void test('switching to a workspace the user is not in is refused and keeps the session', async () => {
    const { user } = await userInTwoWorkspaces();
    const outsider = await createTestWorkspace(harness.prisma);
    const { session, refresh } = await signInOverHttp(user.email, PASSWORD);

    const switched = await send('POST', '/auth/session/workspace', {
      bearer: session.accessToken,
      cookie: refresh,
      body: { workspaceId: outsider.id },
    });
    assert.equal(switched.status, 403);
    assert.equal(switched.setCookie, undefined);
    assert.equal((await entries(user.id, 'auth.workspace_switched')).length, 0);
    assert.equal((await send('GET', '/auth/me/access', { bearer: session.accessToken })).status, 200);
    assert.equal((await send('POST', '/auth/refresh', { cookie: refresh })).status, 200);
  });

  void test('refresh and logout without a cookie', async () => {
    assert.equal((await send('POST', '/auth/refresh')).status, 401);
    const logout = await send('POST', '/auth/logout');
    assert.equal(logout.status, 204, 'signing out with no session still succeeds');
  });
});
