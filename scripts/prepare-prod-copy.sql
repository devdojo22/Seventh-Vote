-- Prepares a COPY of the development database for production (runbook-api §5, "First deployment"). Never run it
-- on the database you copied from: it deletes data.
--   psql -v keep=memphis-city-council -f prepare-prod-copy.sql
-- 1. Deletes every workspace except the one whose slug is :keep, with its members, dossiers, embeddings and runs
--    (the same tables, in the same order, as "Delete workspace" in the app: auth workspace.repository.ts).
-- 2. Clean start: deletes every account and what hangs on one (sessions, invitations, codes, reset links, sign-in
--    attempts, memberships), the audit log, and the Django admin's own users and sessions. The Super Admin is
--    created afterwards with the seed (runbook-auth §5).
-- Kept: the kept workspace's members, dossiers, versions, key records, quotes, officers, embeddings and runs, and the
-- crawler's documents (public record, no workspace).
-- One transaction: if any statement fails (ON_ERROR_STOP), nothing is changed.

\set ON_ERROR_STOP on
BEGIN;

SELECT count(*) = 1 AS keep_found FROM auth.workspaces WHERE slug = :'keep' \gset
\if :keep_found
\else
  \echo 'No workspace with the slug given as keep: nothing changed.'
  SELECT 'stopped'::int;  -- an error, so psql exits non-zero (ON_ERROR_STOP) and the transaction is rolled back
\endif

CREATE TEMP TABLE gone ON COMMIT DROP AS SELECT id FROM auth.workspaces WHERE slug <> :'keep';
SELECT string_agg(slug, ', ') AS deleting FROM auth.workspaces WHERE id IN (SELECT id FROM gone);

-- 1. Other workspaces: app data first (deleteAppData), then the workspace itself.
DELETE FROM app.simulation_runs WHERE workspace_id IN (SELECT id FROM gone);
DELETE FROM app.dossier_embeddings WHERE workspace_id IN (SELECT id FROM gone)
  OR member_id IN (SELECT id FROM app.members WHERE workspace_id IN (SELECT id FROM gone))
  OR dossier_version_id IN (SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id
                            WHERE d.workspace_id IN (SELECT id FROM gone));
DELETE FROM app.council_officers WHERE workspace_id IN (SELECT id FROM gone)
  OR member_id IN (SELECT id FROM app.members WHERE workspace_id IN (SELECT id FROM gone));
UPDATE app.dossiers SET current_version_id = NULL WHERE workspace_id IN (SELECT id FROM gone);
DELETE FROM app.review_status_changes WHERE version_id IN (
  SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id WHERE d.workspace_id IN (SELECT id FROM gone));
DELETE FROM app.key_records WHERE version_id IN (
  SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id WHERE d.workspace_id IN (SELECT id FROM gone));
DELETE FROM app.voice_quotes WHERE version_id IN (
  SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id WHERE d.workspace_id IN (SELECT id FROM gone));
DELETE FROM app.dossier_archive_events WHERE dossier_id IN (SELECT id FROM app.dossiers WHERE workspace_id IN (SELECT id FROM gone));
DELETE FROM app.dossier_versions WHERE dossier_id IN (SELECT id FROM app.dossiers WHERE workspace_id IN (SELECT id FROM gone));
DELETE FROM app.dossiers WHERE workspace_id IN (SELECT id FROM gone);
DELETE FROM app.members WHERE workspace_id IN (SELECT id FROM gone);

-- 2. Clean start: no accounts. TRUNCATE fails, and so changes nothing, if a table not listed here still points at one.
TRUNCATE auth.refresh_tokens, auth.password_reset_tokens, auth.invitations, auth.email_otp_challenges,
         auth.login_attempts, auth.memberships, auth.audit_log, auth.users;
TRUNCATE app.django_session, app.django_admin_log, app.auth_user_groups, app.auth_user_user_permissions, app.auth_user;

DELETE FROM auth.workspaces WHERE id IN (SELECT id FROM gone);

-- Checks: stop (and roll back) if anything is left over.
SELECT
  (SELECT count(*) FROM auth.workspaces) = 1
  AND NOT EXISTS (SELECT 1 FROM app.members WHERE workspace_id NOT IN (SELECT id FROM auth.workspaces))
  AND NOT EXISTS (SELECT 1 FROM app.dossiers WHERE workspace_id NOT IN (SELECT id FROM auth.workspaces))
  AND NOT EXISTS (SELECT 1 FROM app.simulation_runs WHERE workspace_id NOT IN (SELECT id FROM auth.workspaces))
  AND NOT EXISTS (SELECT 1 FROM app.dossier_embeddings WHERE workspace_id NOT IN (SELECT id FROM auth.workspaces))
  AND NOT EXISTS (SELECT 1 FROM app.council_officers WHERE workspace_id NOT IN (SELECT id FROM auth.workspaces))
  AND (SELECT count(*) FROM auth.users) = 0
  AND (SELECT count(*) FROM app.auth_user) = 0
  AS clean \gset
\if :clean
  COMMIT;
  \echo 'Done: one workspace left, no accounts.'
\else
  \echo 'Check failed: nothing changed.'
  SELECT 'stopped'::int;  -- an error: psql exits non-zero and the transaction is rolled back
\endif
