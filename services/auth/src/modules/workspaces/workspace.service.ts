import { Role, type Workspace } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { isUniqueConstraintViolation } from '../../shared/errors/prisma-errors.js';
import type {
  AdminWorkspaceResponse,
  AffiliateSeatsResponse,
  DesignatePrincipalResponse,
  InvitationResponse,
  MemberResponse,
  MembersResponse,
  CouncilProfile,
  VoteRules,
  WorkspaceResponse,
  WorkspaceSettingsResponse,
} from '../../shared/types/api.types.js';
import type { RequestContext } from '../../shared/http/request-context.js';
import type { AuditActor, AuditMeta } from '../audit/audit.types.js';
import type { InvitationService } from '../invitations/invitation.service.js';
import type { UserRepository } from '../users/user.repository.js';
import { displayName } from '../users/user-display.js';
import { toAffiliateSeats } from './affiliate-seats.js';
import { councilProfileAuditMeta, councilProfileOf, toCouncilProfileColumn } from './council-profile.js';
import type {
  DossierGrants,
  MembershipRepository,
  MembershipWithUser,
  TransferResult,
} from './membership.repository.js';
import {
  mergeVoteRules,
  toVoteRulesUpdate,
  voteProcedureOf,
  voteRulesOf,
  voteRulesProblems,
} from './vote-rules.js';
import { WORKSPACE_ARCHIVED } from './workspace-access.service.js';
import type {
  CreateWorkspaceInput,
  DesignatePrincipalInput,
  InviteAffiliateInput,
  UpdateSeatLimitInput,
  VoteRulesInput,
} from './workspace.validation.js';
import { WorkspaceArchived } from './workspace-locks.js';
import type { LifecycleResult, WorkspaceRepository } from './workspace.repository.js';

async function inActiveWorkspace<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof WorkspaceArchived) throw new HttpError(409, WORKSPACE_ARCHIVED);
    throw error;
  }
}

export interface WorkspaceServiceDependencies {
  workspaces: WorkspaceRepository;
  memberships: MembershipRepository;
  users: UserRepository;
  invitations: InvitationService;
  now: () => Date;
}

function toMemberResponse(membership: MembershipWithUser): MemberResponse {
  return {
    userId: membership.userId,
    email: membership.user.email,
    name: displayName(membership.user),
    role: membership.role,
    canEditDossiers: membership.canEditDossiers,
    canApproveDossiers: membership.canApproveDossiers,
    joinedAt: membership.createdAt.toISOString(),
  };
}

function toSettingsResponse(workspace: Workspace, canConfigure: boolean): WorkspaceSettingsResponse {
  return {
    workspaceId: workspace.id,
    name: workspace.name,
    voteRules: voteRulesOf(workspace),
    voteProcedure: voteProcedureOf(workspace),
    councilProfile: councilProfileOf(workspace),
    canConfigure,
    updatedAt: workspace.updatedAt.toISOString(),
  };
}

function assertUnchangedSince(current: Workspace, expectedUpdatedAt: string): void {
  if (current.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) {
    throw new HttpError(409, 'Someone else changed these settings since you opened them', { code: 'version_conflict' });
  }
}

function actorOf(actorId: string, context: RequestContext): AuditActor {
  return { userId: actorId, ip: context.ip };
}

function voteRulesAuditMeta(rules: VoteRules): AuditMeta {
  return {
    bodySize: rules.bodySize,
    majorityThreshold: rules.majorityThreshold,
    quorum: rules.quorum,
    actions: rules.actions.map((a) => a.id).join(', '),
    recusal: rules.recusal,
    tieBreak: rules.tieBreak,
  };
}

function toWorkspaceResponse(workspace: Workspace): WorkspaceResponse {
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    archivedAt: workspace.archivedAt?.toISOString() ?? null,
    createdAt: workspace.createdAt.toISOString(),
  };
}

export class WorkspaceService {
  constructor(private readonly deps: WorkspaceServiceDependencies) {}

  async create(actorId: string, input: CreateWorkspaceInput, context: RequestContext): Promise<WorkspaceResponse> {
    const workspace = await this.deps.workspaces.create(input, actorOf(actorId, context));
    if (!workspace) throw new HttpError(409, 'A workspace with this slug already exists');
    return toWorkspaceResponse(workspace);
  }

  async listOverview(): Promise<AdminWorkspaceResponse[]> {
    return (await this.deps.workspaces.listOverview(this.deps.now())).map(({ affiliateSeats, ...workspace }) => ({
      ...toWorkspaceResponse(workspace),
      principal:
        workspace.principal === null
          ? null
          : {
              userId: workspace.principal.id,
              email: workspace.principal.email,
              name: displayName(workspace.principal),
            },
      memberCount: workspace.memberCount,
      affiliateSeats: toAffiliateSeats(affiliateSeats),
    }));
  }

  async updateSeatLimit(
    actorId: string,
    workspaceId: string,
    { seatLimit }: UpdateSeatLimitInput,
    context: RequestContext,
  ): Promise<AffiliateSeatsResponse> {
    const result = await this.deps.workspaces.updateSeatLimit(
      workspaceId,
      seatLimit,
      { userId: actorId, ip: context.ip },
      this.deps.now(),
    );
    if (result.status === 'not-found') throw new HttpError(404, 'Workspace not found');
    return toAffiliateSeats(result.usage);
  }

  async designatePrincipal(
    actorId: string,
    workspaceId: string,
    { email, previousPrincipal }: DesignatePrincipalInput,
    context: RequestContext,
  ): Promise<DesignatePrincipalResponse> {
    const workspace = await this.requireWorkspace(workspaceId);
    if (workspace.archivedAt !== null) throw new HttpError(409, WORKSPACE_ARCHIVED);
    const user = await this.deps.users.findByEmail(email);
    const membership = user ? await this.deps.memberships.find(user.id, workspaceId) : null;

    if (user && membership) {
      return this.transferPrincipalTo(user.id, workspaceId, previousPrincipal, actorId, context);
    }

    const invitation = await this.deps.invitations.invite(
      {
        workspace,
        email,
        role: Role.PRINCIPAL,
        canEditDossiers: false,
        canApproveDossiers: false,
        previousPrincipalOutcome: previousPrincipal,
        invitedById: actorId,
      },
      context,
    );
    return { status: 'invited', invitation };
  }

  private async transferPrincipalTo(
    userId: string,
    workspaceId: string,
    previousPrincipal: DesignatePrincipalInput['previousPrincipal'],
    actorId: string,
    context: RequestContext,
  ): Promise<DesignatePrincipalResponse> {
    let result: TransferResult;
    try {
      result = await this.deps.memberships.transferPrincipal(
        userId,
        workspaceId,
        previousPrincipal,
        this.deps.now(),
        actorOf(actorId, context),
      );
    } catch (error) {
      if (isUniqueConstraintViolation(error)) throw new HttpError(409, 'The Principal changed meanwhile. Try again.');
      throw error;
    }
    switch (result.status) {
      case 'workspace-unavailable':
        throw new HttpError(409, 'The workspace was archived or deleted meanwhile.');
      case 'not-member':
        throw new HttpError(409, 'This person left the workspace meanwhile. Try again.');
      case 'already-principal':
        throw new HttpError(409, 'This user is already the Principal');
      case 'transferred':
        break;
    }
    const principal = await this.deps.memberships.findWithUser(userId, workspaceId);
    if (!principal) throw new HttpError(409, 'The membership changed meanwhile. Try again.');
    return { status: 'transferred', principal: toMemberResponse(principal) };
  }

  async archive(actorId: string, workspaceId: string, context: RequestContext): Promise<void> {
    const result = await this.deps.workspaces.archive(workspaceId, this.deps.now(), actorOf(actorId, context));
    this.assertLifecycleChanged(result, 'This workspace is already archived');
  }

  async restore(actorId: string, workspaceId: string, context: RequestContext): Promise<void> {
    const result = await this.deps.workspaces.restore(workspaceId, actorOf(actorId, context));
    this.assertLifecycleChanged(result, 'This workspace is not archived');
  }

  async deletePermanently(
    actorId: string,
    workspaceId: string,
    confirmSlug: string,
    context: RequestContext,
  ): Promise<void> {
    const result = await this.deps.workspaces.deletePermanently(
      workspaceId,
      confirmSlug,
      { userId: actorId, ip: context.ip },
      this.deps.now(),
    );
    switch (result) {
      case 'not-found':
        throw new HttpError(404, 'Workspace not found');
      case 'not-archived':
        throw new HttpError(409, 'Archive the workspace before deleting it permanently');
      case 'confirmation-mismatch':
        throw new HttpError(400, 'The confirmation does not match the workspace slug');
      case 'deleted':
        return;
    }
  }

  async listMembers(workspaceId: string): Promise<MembersResponse> {
    const members = await this.deps.memberships.listForWorkspace(workspaceId);
    const usage = await this.deps.workspaces.readAffiliateSeats(workspaceId, this.deps.now());
    if (!usage) throw new HttpError(404, 'Workspace not found');
    return { members: members.map(toMemberResponse), affiliateSeats: toAffiliateSeats(usage) };
  }

  async inviteAffiliate(
    actorId: string,
    workspaceId: string,
    input: InviteAffiliateInput,
    context: RequestContext,
  ): Promise<InvitationResponse> {
    const workspace = await this.requireWorkspace(workspaceId);
    const user = await this.deps.users.findByEmail(input.email);
    if (user && (await this.deps.memberships.find(user.id, workspaceId))) {
      throw new HttpError(409, 'This person is already a member of the workspace');
    }
    return this.deps.invitations.invite(
      {
        workspace,
        email: input.email,
        role: Role.AFFILIATE,
        canEditDossiers: input.canEditDossiers,
        canApproveDossiers: input.canApproveDossiers,
        previousPrincipalOutcome: null,
        invitedById: actorId,
      },
      context,
    );
  }

  listInvitations(workspaceId: string, roles: readonly Role[]): Promise<InvitationResponse[]> {
    return this.deps.invitations.listPending(workspaceId, roles);
  }

  revokeInvitation(
    actorId: string,
    workspaceId: string,
    invitationId: string,
    roles: readonly Role[],
    context: RequestContext,
  ): Promise<void> {
    return this.deps.invitations.revoke(actorId, workspaceId, invitationId, roles, context);
  }

  async setDossierGrants(
    actorId: string,
    workspaceId: string,
    userId: string,
    grants: DossierGrants,
    context: RequestContext,
  ): Promise<MemberResponse> {
    await this.requireAffiliate(userId, workspaceId, 'The Principal always has every permission');
    const updated = await inActiveWorkspace(
      this.deps.memberships.setAffiliateDossierGrants(userId, workspaceId, grants, actorOf(actorId, context)),
    );
    if (!updated) throw new HttpError(404, 'Member not found');
    return toMemberResponse(updated);
  }

  async removeMember(actorId: string, workspaceId: string, userId: string, context: RequestContext): Promise<void> {
    await this.requireAffiliate(
      userId,
      workspaceId,
      'The Principal cannot be removed. A platform administrator must transfer the Principal role first.',
    );
    const removed = await inActiveWorkspace(
      this.deps.memberships.removeAffiliate(userId, workspaceId, this.deps.now(), actorOf(actorId, context)),
    );
    if (!removed) throw new HttpError(404, 'Member not found');
  }

  async getSettings(workspaceId: string, canConfigure: boolean): Promise<WorkspaceSettingsResponse> {
    return toSettingsResponse(await this.requireWorkspace(workspaceId), canConfigure);
  }

  async updateVoteRules(
    actorId: string,
    workspaceId: string,
    input: VoteRulesInput,
    expectedUpdatedAt: string,
    context: RequestContext,
  ): Promise<WorkspaceSettingsResponse> {
    const workspace = await inActiveWorkspace(
      this.deps.workspaces.updateVoteRules(
        workspaceId,
        (current) => {
          assertUnchangedSince(current, expectedUpdatedAt);
          const rules = mergeVoteRules(input, current);
          const problems = voteRulesProblems(rules);
          if (problems.length > 0) {
            throw new HttpError(400, 'Validation failed', {
              code: 'validation_failed',
              details: { formErrors: [], fieldErrors: { voteRules: problems } },
            });
          }
          return { update: toVoteRulesUpdate(rules), auditMeta: voteRulesAuditMeta(rules) };
        },
        actorOf(actorId, context),
      ),
    );
    if (!workspace) throw new HttpError(404, 'Workspace not found');
    return toSettingsResponse(workspace, true);
  }

  async updateCouncilProfile(
    actorId: string,
    workspaceId: string,
    profile: CouncilProfile | null,
    expectedUpdatedAt: string,
    context: RequestContext,
  ): Promise<WorkspaceSettingsResponse> {
    const workspace = await inActiveWorkspace(
      this.deps.workspaces.updateCouncilProfile(
        workspaceId,
        (current) => {
          assertUnchangedSince(current, expectedUpdatedAt);
          return {
            update: { councilProfile: toCouncilProfileColumn(profile) },
            auditMeta: councilProfileAuditMeta(councilProfileOf(current), profile),
          };
        },
        actorOf(actorId, context),
      ),
    );
    if (!workspace) throw new HttpError(404, 'Workspace not found');
    return toSettingsResponse(workspace, true);
  }

  private async requireWorkspace(workspaceId: string): Promise<Workspace> {
    const workspace = await this.deps.workspaces.findById(workspaceId);
    if (!workspace) throw new HttpError(404, 'Workspace not found');
    return workspace;
  }

  private assertLifecycleChanged(result: LifecycleResult, alreadyMessage: string): void {
    if (result === 'not-found') throw new HttpError(404, 'Workspace not found');
    if (result === 'already-in-state') throw new HttpError(409, alreadyMessage);
  }

  private async requireAffiliate(userId: string, workspaceId: string, principalMessage: string): Promise<void> {
    const membership = await this.deps.memberships.find(userId, workspaceId);
    if (!membership) throw new HttpError(404, 'Member not found');
    if (membership.role === Role.PRINCIPAL) throw new HttpError(409, principalMessage);
  }
}
