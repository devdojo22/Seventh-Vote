import {
  PreviousPrincipalOutcome,
  Role,
  type Invitation,
  type Prisma,
  type PrismaClient,
  type Workspace,
} from '@prisma/client';
import { insertAuditEntry } from '../audit/audit.repository.js';
import type { AuditEntry } from '../audit/audit.types.js';
import {
  AffiliateSeatLimitReached,
  assertSeatCanBeOccupied,
  assertSeatCanBeReserved,
} from '../workspaces/affiliate-seats.js';
import { grantMembership, type PrincipalChange } from '../workspaces/membership.repository.js';
import { lockWorkspace } from '../workspaces/workspace.repository.js';

export type InvitationWithWorkspace = Invitation & { workspace: Workspace };

export interface NewInvitation {
  workspaceId: string;
  email: string;
  role: Role;
  canEditDossiers: boolean;
  canApproveDossiers: boolean;
  previousPrincipalOutcome: PreviousPrincipalOutcome | null;
  tokenHash: string;
  invitedById: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface NewAccount {
  email: string;
  firstName: string;
  lastName: string;
  passwordHash: string;
}

export type AcceptResult =
  | { status: 'accepted'; userId: string; workspaceId: string; role: Role; change: PrincipalChange }
  | { status: 'invalid' }
  | { status: 'account-exists' }
  | { status: 'ineligible' }
  | { status: 'seat-limit' };

export type CreateInvitationResult =
  | { status: 'created'; invitation: Invitation }
  | { status: 'workspace-unavailable' }
  | { status: 'seat-limit' };

export interface InvitationRepository {
  create(invitation: NewInvitation): Promise<CreateInvitationResult>;
  markSent(
    invitation: Pick<Invitation, 'id' | 'workspaceId' | 'email' | 'role'>,
    now: Date,
    sentAudit: AuditEntry,
  ): Promise<boolean>;
  findByHash(tokenHash: string): Promise<InvitationWithWorkspace | null>;
  listPending(workspaceId: string, now: Date, roles: readonly Role[]): Promise<Invitation[]>;
  revoke(
    id: string,
    workspaceId: string,
    now: Date,
    roles: readonly Role[],
    revokedAudit: AuditEntry | null,
  ): Promise<boolean>;
  acceptWithNewAccount(id: string, account: NewAccount, now: Date, ip: string | null): Promise<AcceptResult>;
  acceptForUser(id: string, userId: string, now: Date, ip: string | null): Promise<AcceptResult>;
}

async function lockInvitationWorkspace(tx: Prisma.TransactionClient, id: string): Promise<boolean> {
  const invitation = await tx.invitation.findUnique({ where: { id }, select: { workspaceId: true } });
  if (!invitation) return false;
  await lockWorkspace(tx, invitation.workspaceId);
  return true;
}

async function claim(tx: Prisma.TransactionClient, id: string, now: Date): Promise<Invitation | null> {
  const { count } = await tx.invitation.updateMany({
    where: {
      id,
      sentAt: { not: null },
      acceptedAt: null,
      revokedAt: null,
      expiresAt: { gt: now },
      workspace: { archivedAt: null },
    },
    data: { acceptedAt: now },
  });
  return count === 1 ? tx.invitation.findUnique({ where: { id } }) : null;
}

interface Acceptance {
  now: Date;
  ip: string | null;
  newAccount: boolean;
}

async function grant(
  tx: Prisma.TransactionClient,
  invitation: Invitation,
  userId: string,
  { now, ip, newAccount }: Acceptance,
): Promise<AcceptResult> {
  const { workspaceId, role } = invitation;
  const change = await grantMembership(tx, {
    userId,
    workspaceId,
    role,
    canEditDossiers: invitation.canEditDossiers,
    canApproveDossiers: invitation.canApproveDossiers,
    previousPrincipal: invitation.previousPrincipalOutcome ?? PreviousPrincipalOutcome.REMOVE,
    now,
  });
  await insertAuditEntry(tx, {
    action: 'invitation.accepted',
    userId,
    workspaceId,
    ip,
    meta: { invitationId: invitation.id, role, newAccount },
  });
  if (role === Role.PRINCIPAL) {
    await insertAuditEntry(tx, {
      action: 'workspace.principal_transferred',
      userId: invitation.invitedById,
      workspaceId,
      ip,
      meta: {
        fromUserId: change.previousPrincipalId,
        toUserId: userId,
        previousPrincipalOutcome: change.previousPrincipalOutcome,
      },
    });
  }
  return { status: 'accepted', userId, workspaceId, role, change };
}

/** An acceptance that ran out of seats was rolled back whole (the invitation is not consumed); report it. */
async function withinSeatLimit(acceptance: Promise<AcceptResult>): Promise<AcceptResult> {
  try {
    return await acceptance;
  } catch (error) {
    if (error instanceof AffiliateSeatLimitReached) return { status: 'seat-limit' };
    throw error;
  }
}

export class PrismaInvitationRepository implements InvitationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(invitation: NewInvitation): Promise<CreateInvitationResult> {
    const { workspaceId, role, email, previousPrincipalOutcome } = invitation;
    try {
      return await this.prisma.$transaction(async (tx): Promise<CreateInvitationResult> => {
        await lockWorkspace(tx, workspaceId);
        const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { archivedAt: true } });
        if (workspace?.archivedAt !== null) return { status: 'workspace-unavailable' };
        if (role === Role.AFFILIATE) {
          await assertSeatCanBeReserved(tx, workspaceId, invitation.createdAt, { replacingEmail: email });
        } else if (
          previousPrincipalOutcome === PreviousPrincipalOutcome.KEEP_AS_AFFILIATE &&
          (await tx.membership.count({ where: { workspaceId, role: Role.PRINCIPAL } })) > 0
        ) {
          await assertSeatCanBeOccupied(tx, workspaceId, 1);
        }
        return { status: 'created', invitation: await tx.invitation.create({ data: { ...invitation, sentAt: null } }) };
      });
    } catch (error) {
      if (error instanceof AffiliateSeatLimitReached) return { status: 'seat-limit' };
      throw error;
    }
  }

  markSent(
    { id, workspaceId, email, role }: Pick<Invitation, 'id' | 'workspaceId' | 'email' | 'role'>,
    now: Date,
    sentAudit: AuditEntry,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invitation:${workspaceId}`}))`;
      const { count } = await tx.invitation.updateMany({
        where: { id, sentAt: null, acceptedAt: null, revokedAt: null },
        data: { sentAt: now },
      });
      if (count !== 1) return false;
      await tx.invitation.updateMany({
        where: {
          workspaceId,
          id: { not: id },
          sentAt: { not: null },
          acceptedAt: null,
          revokedAt: null,
          OR: [{ email, role }, ...(role === Role.PRINCIPAL ? [{ role: Role.PRINCIPAL }] : [])],
        },
        data: { revokedAt: now },
      });
      await insertAuditEntry(tx, sentAudit);
      return true;
    });
  }

  findByHash(tokenHash: string): Promise<InvitationWithWorkspace | null> {
    return this.prisma.invitation.findUnique({ where: { tokenHash }, include: { workspace: true } });
  }

  listPending(workspaceId: string, now: Date, roles: readonly Role[]): Promise<Invitation[]> {
    return this.prisma.invitation.findMany({
      where: {
        workspaceId,
        role: { in: [...roles] },
        sentAt: { not: null },
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  revoke(
    id: string,
    workspaceId: string,
    now: Date,
    roles: readonly Role[],
    revokedAudit: AuditEntry | null,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.invitation.updateMany({
        where: { id, workspaceId, role: { in: [...roles] }, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      if (count !== 1) return false;
      if (revokedAudit !== null) await insertAuditEntry(tx, revokedAudit);
      return true;
    });
  }

  acceptWithNewAccount(id: string, account: NewAccount, now: Date, ip: string | null): Promise<AcceptResult> {
    return withinSeatLimit(
      this.prisma.$transaction(async (tx): Promise<AcceptResult> => {
        if (!(await lockInvitationWorkspace(tx, id))) return { status: 'invalid' };
        if (await tx.user.findUnique({ where: { email: account.email } })) return { status: 'account-exists' };
        const invitation = await claim(tx, id, now);
        if (!invitation) return { status: 'invalid' };
        const user = await tx.user.create({ data: { ...account, emailVerifiedAt: now } });
        return grant(tx, invitation, user.id, { now, ip, newAccount: true });
      }),
    );
  }

  acceptForUser(id: string, userId: string, now: Date, ip: string | null): Promise<AcceptResult> {
    return withinSeatLimit(
      this.prisma.$transaction(async (tx): Promise<AcceptResult> => {
        if (!(await lockInvitationWorkspace(tx, id))) return { status: 'invalid' };
        const user = await tx.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } });
        if (user?.isSuperAdmin) return { status: 'ineligible' };
        const invitation = await claim(tx, id, now);
        if (!invitation) return { status: 'invalid' };
        return grant(tx, invitation, userId, { now, ip, newAccount: false });
      }),
    );
  }
}
