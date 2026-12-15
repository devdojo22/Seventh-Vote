import {
  PreviousPrincipalOutcome,
  Role,
  type Membership,
  type Prisma,
  type PrismaClient,
  type User,
  type Workspace,
} from '@prisma/client';
import { insertAuditEntry } from '../audit/audit.repository.js';
import type { AuditActor } from '../audit/audit.types.js';
import { assertSeatCanBeOccupied } from './affiliate-seats.js';
import { lockActiveWorkspace, lockWorkspace } from './workspace.repository.js';

export type MembershipScope = Pick<Membership, 'workspaceId' | 'role'>;

export type DossierGrants = Partial<Pick<Membership, 'canEditDossiers' | 'canApproveDossiers'>>;

export type MembershipWithUser = Membership & { user: User };
export type MembershipWithWorkspace = Membership & { workspace: Workspace };

const IN_ACTIVE_WORKSPACE = { workspace: { archivedAt: null } } satisfies Prisma.MembershipWhereInput;

export interface GrantedMembership {
  userId: string;
  workspaceId: string;
  role: Role;
  canEditDossiers: boolean;
  canApproveDossiers: boolean;
  previousPrincipal: PreviousPrincipalOutcome;
  now: Date;
}

export interface PrincipalChange {
  previousPrincipalId: string | null;
  previousPrincipalOutcome: PreviousPrincipalOutcome | null;
}

export type TransferResult =
  | ({ status: 'transferred' } & PrincipalChange)
  | { status: 'workspace-unavailable' }
  | { status: 'not-member' }
  | { status: 'already-principal' };

async function revokeWorkspaceSessions(
  tx: Prisma.TransactionClient,
  userIds: readonly string[],
  workspaceId: string,
  now: Date,
): Promise<void> {
  if (userIds.length === 0) return;
  await tx.refreshToken.updateMany({
    where: { userId: { in: [...userIds] }, workspaceId, revokedAt: null },
    data: { revokedAt: now },
  });
}

/**
 * Withdraws the user's pending affiliate invitations to this workspace. Each one was written for the membership the
 * user had (or lacked) when it was sent; once that changes (joined, promoted, removed), accepting a leftover link
 * must not bring someone back or restore rights taken away since. Returns how many were withdrawn.
 */
async function withdrawPendingAffiliateInvitations(
  tx: Prisma.TransactionClient,
  userId: string,
  workspaceId: string,
  now: Date,
): Promise<number> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) return 0;
  const { count } = await tx.invitation.updateMany({
    where: { workspaceId, email: user.email, role: Role.AFFILIATE, acceptedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  return count;
}

export async function grantMembership(tx: Prisma.TransactionClient, grant: GrantedMembership): Promise<PrincipalChange> {
  const { userId, workspaceId, role, canEditDossiers, canApproveDossiers, previousPrincipal, now } = grant;
  const existing = await tx.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
  await withdrawPendingAffiliateInvitations(tx, userId, workspaceId, now);
  if (role === Role.AFFILIATE) {
    await assertSeatCanBeOccupied(tx, workspaceId, existing ? 0 : 1);
    // An existing member keeps the rights the Principal last set: an invitation only grants rights to a newcomer.
    await tx.membership.upsert({
      where: { userId_workspaceId: { userId, workspaceId } },
      update: {},
      create: { userId, workspaceId, role, canEditDossiers, canApproveDossiers },
    });
    return { previousPrincipalId: null, previousPrincipalOutcome: null };
  }

  const previous = await tx.membership.findFirst({
    where: { workspaceId, role: Role.PRINCIPAL, userId: { not: userId } },
  });
  const keptAsAffiliate = previous !== null && previousPrincipal === PreviousPrincipalOutcome.KEEP_AS_AFFILIATE;
  const promotedAffiliate = existing?.role === Role.AFFILIATE;
  await assertSeatCanBeOccupied(tx, workspaceId, (keptAsAffiliate ? 1 : 0) - (promotedAffiliate ? 1 : 0));
  await tx.invitation.updateMany({
    where: { workspaceId, role: Role.PRINCIPAL, acceptedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  if (previous) {
    if (previousPrincipal === PreviousPrincipalOutcome.KEEP_AS_AFFILIATE) {
      await tx.membership.update({
        where: { id: previous.id },
        data: { role: Role.AFFILIATE, canEditDossiers: false, canApproveDossiers: false },
      });
    } else {
      await tx.membership.delete({ where: { id: previous.id } });
    }
    await revokeWorkspaceSessions(tx, [previous.userId], workspaceId, now);
    await withdrawPendingAffiliateInvitations(tx, previous.userId, workspaceId, now);
  }
  await tx.membership.upsert({
    where: { userId_workspaceId: { userId, workspaceId } },
    update: { role: Role.PRINCIPAL },
    create: { userId, workspaceId, role: Role.PRINCIPAL },
  });
  return previous
    ? { previousPrincipalId: previous.userId, previousPrincipalOutcome: previousPrincipal }
    : { previousPrincipalId: null, previousPrincipalOutcome: null };
}

export interface MembershipRepository {
  find(userId: string, workspaceId: string): Promise<Membership | null>;
  findActive(userId: string, workspaceId: string): Promise<Membership | null>;
  findActiveWithWorkspace(userId: string, workspaceId: string): Promise<MembershipWithWorkspace | null>;
  findWithUser(userId: string, workspaceId: string): Promise<MembershipWithUser | null>;
  listActiveForUser(userId: string): Promise<MembershipWithWorkspace[]>;
  listForWorkspace(workspaceId: string): Promise<MembershipWithUser[]>;
  transferPrincipal(
    userId: string,
    workspaceId: string,
    previousPrincipal: PreviousPrincipalOutcome,
    now: Date,
    actor: AuditActor,
  ): Promise<TransferResult>;
  setAffiliateDossierGrants(
    userId: string,
    workspaceId: string,
    grants: DossierGrants,
    actor: AuditActor,
  ): Promise<MembershipWithUser | null>;
  removeAffiliate(userId: string, workspaceId: string, now: Date, actor: AuditActor): Promise<boolean>;
}

export class PrismaMembershipRepository implements MembershipRepository {
  constructor(private readonly prisma: PrismaClient) {}

  find(userId: string, workspaceId: string): Promise<Membership | null> {
    return this.prisma.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
  }

  findActive(userId: string, workspaceId: string): Promise<Membership | null> {
    return this.prisma.membership.findFirst({ where: { userId, workspaceId, ...IN_ACTIVE_WORKSPACE } });
  }

  findActiveWithWorkspace(userId: string, workspaceId: string): Promise<MembershipWithWorkspace | null> {
    return this.prisma.membership.findFirst({
      where: { userId, workspaceId, ...IN_ACTIVE_WORKSPACE },
      include: { workspace: true },
    });
  }

  findWithUser(userId: string, workspaceId: string): Promise<MembershipWithUser | null> {
    return this.prisma.membership.findUnique({
      where: { userId_workspaceId: { userId, workspaceId } },
      include: { user: true },
    });
  }

  listActiveForUser(userId: string): Promise<MembershipWithWorkspace[]> {
    return this.prisma.membership.findMany({
      where: { userId, ...IN_ACTIVE_WORKSPACE },
      include: { workspace: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  listForWorkspace(workspaceId: string): Promise<MembershipWithUser[]> {
    return this.prisma.membership.findMany({
      where: { workspaceId },
      include: { user: true },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });
  }

  transferPrincipal(
    userId: string,
    workspaceId: string,
    previousPrincipal: PreviousPrincipalOutcome,
    now: Date,
    actor: AuditActor,
  ): Promise<TransferResult> {
    return this.prisma.$transaction(async (tx): Promise<TransferResult> => {
      await lockWorkspace(tx, workspaceId);
      const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
      if (workspace?.archivedAt !== null) return { status: 'workspace-unavailable' };
      const membership = await tx.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
      if (!membership) return { status: 'not-member' };
      if (membership.role === Role.PRINCIPAL) return { status: 'already-principal' };
      const change = await grantMembership(tx, {
        userId,
        workspaceId,
        role: Role.PRINCIPAL,
        canEditDossiers: false,
        canApproveDossiers: false,
        previousPrincipal,
        now,
      });
      await insertAuditEntry(tx, {
        action: 'workspace.principal_transferred',
        userId: actor.userId,
        workspaceId,
        ip: actor.ip,
        meta: {
          fromUserId: change.previousPrincipalId,
          toUserId: userId,
          previousPrincipalOutcome: change.previousPrincipalOutcome,
        },
      });
      return { status: 'transferred', ...change };
    });
  }

  setAffiliateDossierGrants(
    userId: string,
    workspaceId: string,
    grants: DossierGrants,
    actor: AuditActor,
  ): Promise<MembershipWithUser | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockActiveWorkspace(tx, workspaceId);
      const { count } = await tx.membership.updateMany({
        where: { userId, workspaceId, role: Role.AFFILIATE },
        data: grants,
      });
      if (count !== 1) return null;
      await insertAuditEntry(tx, {
        action: 'membership.updated',
        userId: actor.userId,
        workspaceId,
        ip: actor.ip,
        meta: { memberId: userId, ...grants },
      });
      return tx.membership.findUnique({
        where: { userId_workspaceId: { userId, workspaceId } },
        include: { user: true },
      });
    });
  }

  removeAffiliate(userId: string, workspaceId: string, now: Date, actor: AuditActor): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await lockActiveWorkspace(tx, workspaceId);
      const { count } = await tx.membership.deleteMany({ where: { userId, workspaceId, role: Role.AFFILIATE } });
      if (count !== 1) return false;
      await revokeWorkspaceSessions(tx, [userId], workspaceId, now);
      const invitationsWithdrawn = await withdrawPendingAffiliateInvitations(tx, userId, workspaceId, now);
      await insertAuditEntry(tx, {
        action: 'membership.removed',
        userId: actor.userId,
        workspaceId,
        ip: actor.ip,
        meta: { memberId: userId, invitationsWithdrawn },
      });
      return true;
    });
  }
}
