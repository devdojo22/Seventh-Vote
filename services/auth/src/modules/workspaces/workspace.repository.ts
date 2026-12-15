import { Role, type Prisma, type PrismaClient, type User, type Workspace } from '@prisma/client';
import { isUniqueConstraintViolation } from '../../shared/errors/prisma-errors.js';
import { insertAuditEntry } from '../audit/audit.repository.js';
import type { AuditAction, AuditActor, AuditMeta } from '../audit/audit.types.js';
import {
  AFFILIATE_MEMBERSHIP,
  pendingAffiliateInvitation,
  readAffiliateSeatUsage,
  type AffiliateSeatUsage,
} from './affiliate-seats.js';

const DELETE_TRANSACTION_TIMEOUT_MS = 60_000;

export interface NewWorkspace {
  name: string;
  slug: string;
}

export type WorkspaceOverview = Workspace & {
  principal: User | null;
  memberCount: number;
  affiliateSeats: AffiliateSeatUsage;
};

export interface SeatLimitActor {
  userId: string;
  ip: string | null;
}

export type SeatLimitResult = { status: 'updated'; usage: AffiliateSeatUsage } | { status: 'not-found' };

export interface VoteRulesUpdate {
  voteBodySize: number;
  voteMajorityThreshold: number;
  voteQuorum: number;
  voteActions: Prisma.InputJsonValue;
  voteRecusal: string;
  voteTieBreak: string;
}

export interface VoteRulesChange {
  update: VoteRulesUpdate;
  auditMeta: AuditMeta;
}

export interface CouncilProfileChange {
  update: { councilProfile: Prisma.InputJsonValue | typeof Prisma.DbNull };
  auditMeta: AuditMeta;
}

export type LifecycleResult = 'done' | 'not-found' | 'already-in-state';

export type DeletionResult = 'deleted' | 'not-found' | 'not-archived' | 'confirmation-mismatch';

export interface DeletionActor {
  userId: string;
  ip: string | null;
}


export async function lockWorkspace(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`workspace:${workspaceId}`}))`;
}

/**
 * Thrown inside a write transaction when the workspace was archived after the request's access check passed, so the
 * whole write rolls back. Services report it as the same 409 the access check gives.
 */
export class WorkspaceArchived extends Error {
  override readonly name = 'WorkspaceArchived';
}

/**
 * Takes the workspace lock (archiving takes it too) and refuses to go on if the workspace is archived: the access
 * check ran before the transaction, and an archive may have landed in between.
 */
export async function lockActiveWorkspace(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  await lockWorkspace(tx, workspaceId);
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { archivedAt: true } });
  if (workspace !== null && workspace.archivedAt !== null) throw new WorkspaceArchived('Workspace is archived');
}

async function deleteAppData(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  const [schema] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass('app.members') IS NOT NULL AS present`;
  if (schema?.present !== true) return;

  // Tables added by later API migrations: skipped where those migrations have not run yet, instead of failing the
  // whole deletion on a missing relation.
  const [later] = await tx.$queryRaw<{ runs: boolean; embeddings: boolean; officers: boolean }[]>`
    SELECT to_regclass('app.simulation_runs') IS NOT NULL AS runs,
           to_regclass('app.dossier_embeddings') IS NOT NULL AS embeddings,
           to_regclass('app.council_officers') IS NOT NULL AS officers`;
  if (later?.runs === true) {
    await tx.$executeRaw`DELETE FROM app.simulation_runs WHERE workspace_id = ${workspaceId}::uuid`;
  }
  if (later?.embeddings === true) {
    await tx.$executeRaw`
      DELETE FROM app.dossier_embeddings WHERE workspace_id = ${workspaceId}::uuid
        OR member_id IN (SELECT id FROM app.members WHERE workspace_id = ${workspaceId}::uuid)
        OR dossier_version_id IN (
          SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id
          WHERE d.workspace_id = ${workspaceId}::uuid)`;
  }
  if (later?.officers === true) {
    await tx.$executeRaw`
      DELETE FROM app.council_officers WHERE workspace_id = ${workspaceId}::uuid
        OR member_id IN (SELECT id FROM app.members WHERE workspace_id = ${workspaceId}::uuid)`;
  }
  await tx.$executeRaw`UPDATE app.dossiers SET current_version_id = NULL WHERE workspace_id = ${workspaceId}::uuid`;
  await tx.$executeRaw`
    DELETE FROM app.review_status_changes WHERE version_id IN (
      SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id
      WHERE d.workspace_id = ${workspaceId}::uuid)`;
  await tx.$executeRaw`
    DELETE FROM app.key_records WHERE version_id IN (
      SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id
      WHERE d.workspace_id = ${workspaceId}::uuid)`;
  await tx.$executeRaw`
    DELETE FROM app.voice_quotes WHERE version_id IN (
      SELECT v.id FROM app.dossier_versions v JOIN app.dossiers d ON d.id = v.dossier_id
      WHERE d.workspace_id = ${workspaceId}::uuid)`;
  await tx.$executeRaw`
    DELETE FROM app.dossier_archive_events WHERE dossier_id IN (
      SELECT id FROM app.dossiers WHERE workspace_id = ${workspaceId}::uuid)`;
  await tx.$executeRaw`
    DELETE FROM app.dossier_versions WHERE dossier_id IN (
      SELECT id FROM app.dossiers WHERE workspace_id = ${workspaceId}::uuid)`;
  await tx.$executeRaw`DELETE FROM app.dossiers WHERE workspace_id = ${workspaceId}::uuid`;
  await tx.$executeRaw`DELETE FROM app.members WHERE workspace_id = ${workspaceId}::uuid`;
}

export interface WorkspaceRepository {
  findById(id: string): Promise<Workspace | null>;
  updateVoteRules(
    id: string,
    build: (current: Workspace) => VoteRulesChange,
    actor: AuditActor,
  ): Promise<Workspace | null>;
  updateCouncilProfile(
    id: string,
    build: (current: Workspace) => CouncilProfileChange,
    actor: AuditActor,
  ): Promise<Workspace | null>;
  create(workspace: NewWorkspace, actor: AuditActor): Promise<Workspace | null>;
  listOverview(now: Date): Promise<WorkspaceOverview[]>;
  readAffiliateSeats(id: string, now: Date): Promise<AffiliateSeatUsage | null>;
  updateSeatLimit(id: string, seatLimit: number | null, actor: SeatLimitActor, now: Date): Promise<SeatLimitResult>;
  archive(id: string, now: Date, actor: AuditActor): Promise<LifecycleResult>;
  restore(id: string, actor: AuditActor): Promise<LifecycleResult>;
  deletePermanently(id: string, confirmSlug: string, actor: DeletionActor, now: Date): Promise<DeletionResult>;
}

export class PrismaWorkspaceRepository implements WorkspaceRepository {
  constructor(private readonly prisma: PrismaClient) {}

  findById(id: string): Promise<Workspace | null> {
    return this.prisma.workspace.findUnique({ where: { id } });
  }

  updateVoteRules(
    id: string,
    build: (current: Workspace) => VoteRulesChange,
    actor: AuditActor,
  ): Promise<Workspace | null> {
    return this.updateWithAudit(id, 'workspace.settings_updated', build, actor);
  }

  updateCouncilProfile(
    id: string,
    build: (current: Workspace) => CouncilProfileChange,
    actor: AuditActor,
  ): Promise<Workspace | null> {
    return this.updateWithAudit(id, 'workspace.profile_updated', build, actor);
  }

  /** Locks the row, builds the change from what is stored, and writes it with its audit entry in one transaction. */
  private updateWithAudit(
    id: string,
    action: AuditAction,
    build: (current: Workspace) => { update: Prisma.WorkspaceUpdateInput; auditMeta: AuditMeta },
    actor: AuditActor,
  ): Promise<Workspace | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM workspaces WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.workspace.findUnique({ where: { id } });
      if (!current) return null;
      // Archiving writes this row, so under the row lock this read is final: a frozen workspace takes no changes.
      if (current.archivedAt !== null) throw new WorkspaceArchived('Workspace is archived');
      const { update, auditMeta } = build(current);
      const updated = await tx.workspace.update({ where: { id }, data: update });
      await insertAuditEntry(tx, { action, userId: actor.userId, workspaceId: id, ip: actor.ip, meta: auditMeta });
      return updated;
    });
  }

  async create(workspace: NewWorkspace, actor: AuditActor): Promise<Workspace | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.workspace.create({ data: workspace });
        await insertAuditEntry(tx, {
          action: 'workspace.created',
          userId: actor.userId,
          workspaceId: created.id,
          ip: actor.ip,
          meta: { slug: created.slug },
        });
        return created;
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) return null;
      throw error;
    }
  }

  async listOverview(now: Date): Promise<WorkspaceOverview[]> {
    const workspaces = await this.prisma.workspace.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        memberships: { where: { role: Role.PRINCIPAL }, include: { user: true } },
        _count: { select: { memberships: true } },
      },
    });
    const ids = workspaces.map(({ id }) => id);
    const affiliates = await this.prisma.membership.groupBy({
      by: ['workspaceId'],
      where: { workspaceId: { in: ids }, ...AFFILIATE_MEMBERSHIP },
      _count: { _all: true },
    });
    const pending = await this.prisma.invitation.groupBy({
      by: ['workspaceId'],
      where: { workspaceId: { in: ids }, ...pendingAffiliateInvitation(now) },
      _count: { _all: true },
    });
    const affiliateCounts = new Map(affiliates.map((row) => [row.workspaceId, row._count._all]));
    const pendingCounts = new Map(pending.map((row) => [row.workspaceId, row._count._all]));
    return workspaces.map(({ memberships, _count, ...workspace }) => ({
      ...workspace,
      principal: memberships[0]?.user ?? null,
      memberCount: _count.memberships,
      affiliateSeats: {
        seatLimit: workspace.seatLimit,
        activeAffiliates: affiliateCounts.get(workspace.id) ?? 0,
        pendingInvitations: pendingCounts.get(workspace.id) ?? 0,
      },
    }));
  }

  readAffiliateSeats(id: string, now: Date): Promise<AffiliateSeatUsage | null> {
    return readAffiliateSeatUsage(this.prisma, id, now);
  }

  updateSeatLimit(id: string, seatLimit: number | null, actor: SeatLimitActor, now: Date): Promise<SeatLimitResult> {
    return this.prisma.$transaction(async (tx): Promise<SeatLimitResult> => {
      await lockWorkspace(tx, id);
      const workspace = await tx.workspace.findUnique({ where: { id }, select: { seatLimit: true } });
      if (!workspace) return { status: 'not-found' };
      if (workspace.seatLimit !== seatLimit) {
        await tx.workspace.update({ where: { id }, data: { seatLimit } });
        await insertAuditEntry(tx, {
          action: 'workspace.seat_limit_updated',
          userId: actor.userId,
          workspaceId: id,
          ip: actor.ip,
          meta: { previousSeatLimit: workspace.seatLimit, newSeatLimit: seatLimit },
        });
      }
      const usage = await readAffiliateSeatUsage(tx, id, now);
      return usage ? { status: 'updated', usage } : { status: 'not-found' };
    });
  }

  archive(id: string, now: Date, actor: AuditActor): Promise<LifecycleResult> {
    return this.setArchivedAt(id, now, actor);
  }

  restore(id: string, actor: AuditActor): Promise<LifecycleResult> {
    return this.setArchivedAt(id, null, actor);
  }

 
  deletePermanently(id: string, confirmSlug: string, actor: DeletionActor, now: Date): Promise<DeletionResult> {
    return this.prisma.$transaction(
      async (tx): Promise<DeletionResult> => {
        await lockWorkspace(tx, id);
        const workspace = await tx.workspace.findUnique({ where: { id } });
        if (!workspace) return 'not-found';
        if (workspace.archivedAt === null) return 'not-archived';
        if (workspace.slug !== confirmSlug) return 'confirmation-mismatch';

        await tx.refreshToken.updateMany({ where: { workspaceId: id, revokedAt: null }, data: { revokedAt: now } });
        // The audit trail stays, still under this workspace's id (a plain column, not a relation), with the
        // deletion as its last entry: who acted in the workspace, super-admin access included, outlives it.
        await tx.invitation.deleteMany({ where: { workspaceId: id } });
        await tx.membership.deleteMany({ where: { workspaceId: id } });
        await deleteAppData(tx, id);
        await tx.workspace.delete({ where: { id } });
        await insertAuditEntry(tx, {
          action: 'workspace.deleted',
          userId: actor.userId,
          workspaceId: id,
          ip: actor.ip,
          meta: { workspaceName: workspace.name, slug: workspace.slug },
        });
        return 'deleted';
      },
      { timeout: DELETE_TRANSACTION_TIMEOUT_MS },
    );
  }

  private setArchivedAt(id: string, archivedAt: Date | null, actor: AuditActor): Promise<LifecycleResult> {
    return this.prisma.$transaction(async (tx): Promise<LifecycleResult> => {
      await lockWorkspace(tx, id);
      const workspace = await tx.workspace.findUnique({ where: { id } });
      if (!workspace) return 'not-found';
      if ((workspace.archivedAt === null) === (archivedAt === null)) return 'already-in-state';
      await tx.workspace.update({ where: { id }, data: { archivedAt } });
      await insertAuditEntry(tx, {
        action: archivedAt === null ? 'workspace.restored' : 'workspace.archived',
        userId: actor.userId,
        workspaceId: id,
        ip: actor.ip,
      });
      return 'done';
    });
  }
}
