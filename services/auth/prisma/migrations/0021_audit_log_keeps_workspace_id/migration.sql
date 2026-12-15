-- 0021_audit_log_keeps_workspace_id
-- M6 security review (A3): deleting a workspace must not erase or blur its audit trail. Until now the service
-- deleted the workspace's audit entries, and the foreign key (ON DELETE SET NULL) would have blanked the
-- workspace_id of any entry it kept. The foreign key goes; workspace_id stays a plain, indexed column, so the
-- entries of a deleted workspace keep its id and still read as one history, super-admin access included.
--
-- Drops a constraint only: no data changes, and no column or index changes.
-- To roll back: entries may now refer to deleted workspaces, which the old constraint would reject, so first
-- `UPDATE "audit_log" SET "workspace_id" = NULL WHERE "workspace_id" IS NOT NULL AND "workspace_id" NOT IN
-- (SELECT "id" FROM "workspaces");`, then `ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_workspace_id_fkey"
-- FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;`, then
-- `npx prisma migrate resolve --rolled-back 0021_audit_log_keeps_workspace_id`.

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_workspace_id_fkey";
