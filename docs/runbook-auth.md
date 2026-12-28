# Runbook: auth service

How to run, update and fix the sign-in service (`services/auth`). The API (Django) and gateway (nginx) have their
own parts of the runbook.

All commands run from the repository root on the server. In production, every `docker compose` command takes both
files; this runbook writes that as `$PROD`:

```bash
PROD="-f docker-compose.yml -f docker-compose.prod.yml"
docker compose $PROD ps
```

Locally (development), leave `$PROD` out.

## 1. What it does

- Sign-in with email + password, then an 8-digit code sent by email (required on every sign-in).
- Sessions: a 15-minute access token, renewed with the `sv_refresh` cookie (httpOnly, path `/auth`).
- Password reset and change, workspace invitations, members and their rights, workspace settings, vote rules and
  the council profile.
- An audit log of every sign-in and every change (`auth.audit_log`).

It listens on port 4000 inside Docker. Users reach it only through the gateway at `/auth/...`.
Its data is in the `auth` schema of the shared PostgreSQL database.

## 2. Settings

Set in `.env` at the repository root (see `.env.example`). The service refuses to start if a required setting is
missing or invalid, and its log names the setting.

| Setting | Required | Production value / notes |
|---|---|---|
| `DATABASE_URL` | yes | Set by `docker-compose.yml` from the `POSTGRES_*` values (`?schema=auth`). |
| `JWT_SECRET` | yes | 32+ random characters. Secret. |
| `OTP_HMAC_KEY` | yes | 32+ random characters. Secret. |
| `RESEND_API_KEY` | yes | Resend key with sending access. Secret. |
| `EMAIL_FROM_ADDRESS` | yes | An address on a domain verified in Resend. |
| `APP_BASE_URL` | yes | The site's address, e.g. `https://app.example.com`. Must be `https` in production; used in email links. |
| `NODE_ENV` | no | `production` (the production image sets it). |
| `COOKIE_SECURE` | no | `true`. Production refuses to start without it. |
| `TRUST_PROXY_HOPS` | no | `2`, set in `docker-compose.prod.yml` (CloudPanel's nginx, then the gateway). See §9. |
| `ACCESS_TOKEN_TTL` | no | `15m` (at most `1h`). |
| `REFRESH_TOKEN_TTL_DAYS` | no | `7`: "Keep me signed in" ends after this many days without use. |
| `BROWSER_SESSION_TTL_HOURS` | no | `12`: without "Keep me signed in", the session ends after this many hours without use. |
| `INVITATION_TTL_HOURS` | no | `72`: how long an invitation link works. |
| `CLEANUP_INTERVAL_MINUTES` | no | `60`: removes expired tokens, codes, invitations and old sign-in counters. Never removes accounts. |
| `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`, `PRIVACY_STATEMENT_URL` | no | Shown in emails. |
| `LOG_LEVEL` | no | `info`. `debug` only while investigating. |
| `ERROR_EMAILS` | no | Who gets an email when auth logs an error (comma-separated; the API reads it too). Not an address: auth refuses to start. Blank: no emails. See §6. |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | only for §5 | The first Super Admin. Remove the password from `.env` afterwards. |

After changing `.env`, recreate the service so it reads the new values (a plain restart does not):

```bash
docker compose $PROD up -d auth
```

What changing a secret does:

- `JWT_SECRET`: signed-in users keep their sessions. Their current 15-minute token stops working and the site
  gets a new one automatically. Anyone halfway through entering a sign-in code must start again.
- `OTP_HMAC_KEY`: codes already emailed stop working; users ask for a new code.
- `RESEND_API_KEY`: if it is wrong or revoked, no codes are sent, so **nobody can sign in** (see §8).

## 3. Start, stop, update

```bash
docker compose $PROD up -d --build      # build and start everything (first time, and after an update)
docker compose $PROD ps                 # status: auth should be "healthy"
docker compose $PROD restart auth       # restart only auth (same settings)
docker compose $PROD stop               # stop everything; data is kept
```

To update to a new version:

1. Take a backup (§7).
2. `git pull`
3. `docker compose $PROD up -d --build`
4. Check `docker compose $PROD ps`: auth healthy within about 30 seconds.

## 4. Database migrations

Auth applies its own migrations every time it starts (`prisma migrate deploy` in the image), so an update needs no
separate step. Back up first anyway: a migration can't be undone automatically.

Check which migrations are applied:

```bash
docker compose $PROD exec auth npx prisma migrate status
```

"Database schema is up to date!" is the normal answer.

If a migration fails, auth does not start. Its log names the migration. Fix the cause, then start auth again.
To undo a migration that went through, restore the backup taken before it (§7). Some migrations also list manual
rollback steps in a comment at the top of their `migration.sql` (in `services/auth/prisma/migrations/`).

## 5. The first Super Admin

A new, empty database has no accounts. The seed script creates the Super Admin and the first workspace (Memphis City
Council with its vote rules). Running it again is safe: it only marks the account as Super Admin and keeps
everything else. After the first deployment's data copy (API runbook §5) there are no accounts either; the seed then
finds the copied workspace by its slug and keeps its data and vote rules.

1. In `.env`, set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (the password must meet the password rules).
   `SEED_WORKSPACE_NAME` and `SEED_WORKSPACE_SLUG` are optional.
2. Run the seed with the **development** image (see the note below):

   ```bash
   docker compose run --rm --no-deps auth npm run seed
   ```

3. Sign in with that email and password. The code arrives by email. Then invite the workspace's Principal.
4. Remove `SEED_ADMIN_PASSWORD` from `.env`.

Note: the production image leaves out the tools the seed script needs, so `docker compose $PROD run auth npm run seed`
fails. The command above uses the development image, which connects to the same database. It needs the database
running and the source code on the server.

## 6. Health and logs

```bash
docker compose $PROD ps                              # "healthy" / "unhealthy"
docker compose $PROD exec auth wget -qO- http://127.0.0.1:4000/auth/health
```

`/auth/health` answers `{"status":"ok"}` while auth can reach the database, and 503 when it can't. Docker checks it
every 10 seconds and marks auth unhealthy after 3 failures in a row.

Logs are JSON lines, one per request plus warnings and errors:

```bash
docker compose $PROD logs -f --tail=200 auth
docker compose $PROD logs auth | grep '"level":50'   # errors only (40 = warnings)
```

Health checks are not logged (they would fill the log). When the database is unreachable, the log shows
`health check: database unreachable` with the cause.

Monitoring and alerts for the whole system (the outside uptime check on `/auth/health`, error emails and the backup
ping) are in the API runbook §4.

**Error emails.** When `ERROR_EMAILS` is set, every error auth logs (an unexpected error behind a 500, a failed
background job, an audit write or a sign-in email that failed) is also emailed there, through Resend, with the
subject `[Seventh Vote Auth] <what failed>`. Each kind of error is emailed at most once every 10 minutes, so an
outage sends a few emails, not hundreds. Warnings and info lines are never emailed.

An email carries a summary only: what failed, the error and its stack trace, the request's method, path and id, and
the time. It never carries the request's body, headers, cookies, query or IP, nor user or record ids, and email
addresses, tokens, passwords in URLs and sign-in codes are removed from the error text
(`src/infrastructure/logging/crash-reporter.ts`; its test sends a crashing request full of secrets and checks none
reaches the email). For the rest, search this log for the request id or the time.

If an error email can't be sent, auth logs the warning `error email could not be sent` (a warning, so it doesn't
email itself). To check the setup once, before the site is in use: stop the database for a moment and try to sign
in, which fails with a 500.

```bash
docker compose $PROD stop db     # then try to sign in once in the browser: it fails
docker compose $PROD start db    # one email "[Seventh Vote Auth] unhandled error" arrives
```

## 7. Backup and restore

Auth's data is in the same PostgreSQL database as the API's, so one backup covers both.

Backup (custom format, compressed):

```bash
mkdir -p backups
docker compose $PROD exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > backups/seventh-vote-$(date +%Y%m%d-%H%M).dump
```

Check that the file is not empty (a few MB is normal), and keep a copy off the server.

Restore (replaces the current data):

```bash
docker compose $PROD stop gateway auth api
docker compose $PROD exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
  < backups/seventh-vote-YYYYMMDD-HHMM.dump
docker compose $PROD up -d
```

After a restore, users are signed in exactly as they were at the time of the backup. Sessions started later are gone.

## 8. Common problems

**A user is told "Too many requests" when signing in (429).**
Sign-in limits protect accounts from password guessing:

| Limit | Window |
|---|---|
| 10 failed sign-ins for one account from one address | 30 min |
| 100 failed sign-ins for one account from all addresses | 30 min |
| 30 sign-in requests from one address (successful ones too) | 15 min |
| 10 failed sign-ins from one address | 15 min |
| Codes, password reset, invitations: own limits per address | 15 min |

The limits lift on their own when the window passes. To lift the account limit at once, the user resets their
password ("Forgot password"): that proves they own the mailbox. Hits on the two account limits are in the audit
log as `auth.login_throttled`; the per-address limits are not logged.

**No sign-in codes or emails arrive.**
Look for `auth.otp_send_failed`, `auth.password_reset_email_failed` or `invitation.email_failed` in the audit log
(§10), and for errors in the log (§6). The usual causes:

- the Resend key is wrong or revoked;
- the sending domain is no longer verified in Resend;
- `EMAIL_FROM_ADDRESS` is not on that domain.

Since every sign-in needs a code, this stops all sign-ins.

**Every user seems to share one rate limit, or the audit log shows the same IP for everyone.**
`TRUST_PROXY_HOPS` doesn't match the number of proxies in front of auth. It is `2` in production: the host's web
server, then the gateway. If the hosting setup changes (another proxy or a CDN in front), change it to match. A
value higher than the real number lets a client fake its IP address.

**Auth is unhealthy or keeps restarting.**
Read the log (§6). The usual causes:

- a missing or invalid setting: the log says which;
- the database is not reachable: check `docker compose $PROD ps db`;
- a failed migration (§4).

**An invitation link says it expired.**
Links work for `INVITATION_TTL_HOURS` (72 h). The Principal sends a new invitation from the workspace's Members
page.

## 9. Admin tasks

Open a database prompt:

```bash
docker compose $PROD exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

**Sign a user out everywhere** (for example a lost laptop). This ends all their sessions within seconds:

```sql
UPDATE auth.users SET security_version = security_version + 1 WHERE email = lower('person@example.com');
```

A password change or reset does the same.

**Make an existing account a Super Admin**, or remove that right:

```sql
UPDATE auth.users SET is_super_admin = true WHERE email = lower('person@example.com');
```

**Archive, restore or delete a workspace:** a Super Admin does this in the app. An archived workspace can't be
changed. Deleting is permanent, but its audit log entries are kept (with the workspace's name in the
`workspace.deleted` entry).

## 10. Audit log

Every sign-in and every change is recorded in the same database transaction as the change itself, so a change is
never saved without its entry. Entries are never deleted, also not when their workspace is.

Latest entries:

```sql
SELECT created_at, action, user_id, workspace_id, ip, meta
FROM auth.audit_log ORDER BY created_at DESC LIMIT 50;
```

One user's history:

```sql
SELECT a.created_at, a.action, a.ip, a.meta
FROM auth.audit_log a JOIN auth.users u ON u.id = a.user_id
WHERE u.email = lower('person@example.com') ORDER BY a.created_at DESC;
```

Actions worth watching:

- `auth.login_throttled`: someone hit a sign-in limit.
- `auth.refresh_reuse`: an old session cookie was used again. All of that user's sessions were ended, on every
  device; this can mean a stolen cookie.
- `auth.mfa_failed`: a wrong sign-in code.
- `auth.otp_send_failed`: an email didn't go out.
- `workspace.deleted`, `membership.removed`, `workspace.principal_transferred`: changes to who has access.

## 11. Running the tests

The database tests need their own disposable database, migrated by both services. Locally that is
`seventh_vote_test` in the same Postgres container. Never point the tests at `seventh_vote`, the dev database:
they refuse any database whose name lacks "test" as a separate word (`seventh_vote_test` passes, `latest` does not).

```bash
cd services/auth
TEST_DATABASE_URL="postgresql://<user>:<password>@localhost:5432/seventh_vote_test?schema=auth" npm test
```

In PowerShell, set it first: `$env:TEST_DATABASE_URL = "postgresql://..."`, then `npm test`. The user and password
are `POSTGRES_USER` and `POSTGRES_PASSWORD` from `.env`.

Without `TEST_DATABASE_URL`, only the tests that need no database run; the database suites are skipped. CI
(`.github/workflows/auth-tests.yml`) creates and migrates its own test database on every push to main and on pull
requests that change the auth service or the Django schema. On GitHub it is the "Auth service tests" workflow.
