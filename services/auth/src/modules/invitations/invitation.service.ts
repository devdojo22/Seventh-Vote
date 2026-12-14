import { Role, type Invitation, type PreviousPrincipalOutcome, type User, type Workspace } from '@prisma/client';
import { describeDeliveryError, type EmailSender } from '../../infrastructure/email/email-sender.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isUniqueConstraintViolation } from '../../shared/errors/prisma-errors.js';
import type {
  InvitationAcceptedResponse,
  InvitationPreviewResponse,
  InvitationResponse,
} from '../../shared/types/api.types.js';
import { randomToken, sha256 } from '../../shared/utils/hashing.js';
import type { AuditService, RequestContext } from '../audit/audit.service.js';
import type { PasswordHasher } from '../authentication/password-hasher.js';
import type { UserRepository } from '../users/user.repository.js';
import { WORKSPACE_ARCHIVED } from '../workspaces/workspace-access.service.js';
import { invitationEmail } from './invitation-emails.js';
import type { AcceptResult, InvitationRepository, InvitationWithWorkspace } from './invitation.repository.js';
import type { AcceptInvitationInput } from './invitation.validation.js';

const INVALID_INVITATION = 'This invitation link is invalid or has expired. Ask for a new invitation.';
const ACCOUNT_EXISTS = 'An account already exists for this email address. Sign in to accept the invitation.';
const EMAIL_MISMATCH = 'This invitation was sent to a different email address.';
const SUPER_ADMIN_NO_WORKSPACE_ROLE =
  'Platform administrator accounts cannot hold a workspace role. Use a separate account for workspace work.';
const MS_PER_HOUR = 60 * 60 * 1000;

export interface InvitationServiceDependencies {
  invitations: InvitationRepository;
  users: UserRepository;
  passwords: PasswordHasher;
  email: EmailSender;
  audit: AuditService;
  appBaseUrl: string;
  privacyStatementUrl: string | null;
  ttlMs: number;
  now: () => Date;
}

export interface NewInvitationRequest {
  workspace: Workspace;
  email: string;
  role: Role;
  canEditDossiers: boolean;
  canApproveDossiers: boolean;
  /** PRINCIPAL invitations only: applied to the current Principal when the invitation is accepted. */
  previousPrincipalOutcome: PreviousPrincipalOutcome | null;
  invitedById: string;
}

const AFFILIATE_SEATS_FULL =
  'This workspace has no Affiliate seats available. Free a seat by revoking an invitation or removing an Affiliate, or ask a platform administrator to raise the limit.';
const KEEP_PREVIOUS_PRINCIPAL_NEEDS_SEAT =
  'Keeping the current Principal as an Affiliate needs a free Affiliate seat. Free a seat, raise the seat limit, or remove the current Principal instead.';
const NO_SEAT_TO_ACCEPT =
  'This workspace has no free Affiliate seat right now, so the invitation cannot be accepted yet. Ask the workspace Principal to free a seat, then open the link again.';

function accountExists(): HttpError {
  return new HttpError(409, ACCOUNT_EXISTS, { code: 'account_exists' });
}

function seatLimitReached(message: string): HttpError {
  return new HttpError(409, message, { code: 'affiliate_seat_limit_reached' });
}

export function toInvitationResponse(invitation: Invitation): InvitationResponse {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    canEditDossiers: invitation.canEditDossiers,
    canApproveDossiers: invitation.canApproveDossiers,
    expiresAt: invitation.expiresAt.toISOString(),
    createdAt: invitation.createdAt.toISOString(),
  };
}


export class InvitationService {
  constructor(private readonly deps: InvitationServiceDependencies) {}
  async invite(request: NewInvitationRequest, context: RequestContext): Promise<InvitationResponse> {
    const { workspace, email, role, canEditDossiers, canApproveDossiers, previousPrincipalOutcome, invitedById } =
      request;
    if (workspace.archivedAt !== null) throw new HttpError(409, WORKSPACE_ARCHIVED);
    if ((await this.deps.users.findByEmail(email))?.isSuperAdmin) {
      throw new HttpError(409, SUPER_ADMIN_NO_WORKSPACE_ROLE);
    }
    const token = randomToken();
    const now = this.deps.now();
    const created = await this.deps.invitations.create({
      workspaceId: workspace.id,
      email,
      role,
      canEditDossiers,
      canApproveDossiers,
      previousPrincipalOutcome: role === Role.PRINCIPAL ? previousPrincipalOutcome : null,
      tokenHash: sha256(token),
      invitedById,
      expiresAt: new Date(now.getTime() + this.deps.ttlMs),
      createdAt: now,
    });
    if (created.status === 'workspace-unavailable') {
      throw new HttpError(409, 'The workspace was archived or deleted meanwhile.');
    }
    if (created.status === 'seat-limit') {
      throw seatLimitReached(role === Role.AFFILIATE ? AFFILIATE_SEATS_FULL : KEEP_PREVIOUS_PRINCIPAL_NEEDS_SEAT);
    }
    const { invitation } = created;

    try {
      await this.deps.email.send(
        invitationEmail({
          to: email,
          workspaceName: workspace.name,
          role,
          acceptUrl: `${this.deps.appBaseUrl}/invite#token=${token}`,
          validForHours: Math.round(this.deps.ttlMs / MS_PER_HOUR),
          privacyStatementUrl: this.deps.privacyStatementUrl,
        }),
      );
    } catch (error) {
      context.log.error(
        { invitationId: invitation.id, delivery: describeDeliveryError(error) },
        'invitation email could not be sent',
      );
      await this.deps.invitations.revoke(invitation.id, workspace.id, now, [role], null);
      await this.deps.audit.record(context, {
        action: 'invitation.email_failed',
        userId: invitedById,
        workspaceId: workspace.id,
        meta: { invitationId: invitation.id, role },
      });
      throw new HttpError(502, 'The invitation email could not be sent. Try again.');
    }

    let sent: boolean;
    try {
      sent = await this.deps.invitations.markSent(invitation, this.deps.now(), {
        action: 'invitation.created',
        userId: invitedById,
        workspaceId: workspace.id,
        ip: context.ip,
        meta: { invitationId: invitation.id, role, canEditDossiers, canApproveDossiers },
      });
    } catch (error: unknown) {
      // Any step of the transaction may have failed (lock, update, supersede, audit entry): logged as that.
      context.log.error(
        { invitationId: invitation.id, errorType: error instanceof Error ? error.name : typeof error },
        'invitation could not be saved as sent',
      );
      await this.withdrawUnsaved(invitation.id, workspace.id, role, invitedById, context);
      throw new HttpError(
        500,
        'The invitation email was sent, but the invitation could not be saved, so its link will not work. Invite again.',
      );
    }
    if (!sent) {
      await this.deps.audit.record(context, {
        action: 'invitation.cancelled_while_sending',
        userId: invitedById,
        workspaceId: workspace.id,
        meta: { invitationId: invitation.id, role },
      });
      throw new HttpError(
        409,
        'The invitation was withdrawn while its email was being sent, so the emailed link will not work. Invite again.',
      );
    }
    return toInvitationResponse(invitation);
  }

  private async withdrawUnsaved(
    invitationId: string,
    workspaceId: string,
    role: Role,
    invitedById: string,
    context: RequestContext,
  ): Promise<void> {
    try {
      await this.deps.invitations.revoke(invitationId, workspaceId, this.deps.now(), [role], {
        action: 'invitation.cancelled_while_sending',
        userId: invitedById,
        workspaceId,
        ip: context.ip,
        meta: { invitationId, role, reason: 'not_saved' },
      });
    } catch (error: unknown) {
      context.log.error(
        { invitationId, errorType: error instanceof Error ? error.name : typeof error },
        'unsaved invitation could not be withdrawn',
      );
    }
  }

  /** Pending invitations of the given roles only (see manageableInvitationRoles). */
  async listPending(workspaceId: string, roles: readonly Role[]): Promise<InvitationResponse[]> {
    return (await this.deps.invitations.listPending(workspaceId, this.deps.now(), roles)).map(toInvitationResponse);
  }

  /** Withdraws an invitation whose role is one of `roles`; any other invitation is reported as not found. */
  async revoke(
    actorId: string,
    workspaceId: string,
    invitationId: string,
    roles: readonly Role[],
    context: RequestContext,
  ): Promise<void> {
    const revoked = await this.deps.invitations.revoke(invitationId, workspaceId, this.deps.now(), roles, {
      action: 'invitation.revoked',
      userId: actorId,
      workspaceId,
      ip: context.ip,
      meta: { invitationId },
    });
    if (!revoked) throw new HttpError(404, 'Invitation not found');
  }

  /** What the link holder needs to choose between creating an account and signing in to join. */
  async preview(token: string): Promise<InvitationPreviewResponse> {
    const invitation = await this.usable(token);
    if (!invitation) throw new HttpError(400, INVALID_INVITATION);
    return {
      workspaceName: invitation.workspace.name,
      email: invitation.email,
      role: invitation.role,
      accountExists: (await this.deps.users.findByEmail(invitation.email)) !== null,
      expiresAt: invitation.expiresAt.toISOString(),
    };
  }

  /** Creates the invited account (its email counts as verified: the link reached it) and its membership. */
  async acceptWithNewAccount(input: AcceptInvitationInput, context: RequestContext): Promise<InvitationAcceptedResponse> {
    const invitation = await this.usable(input.token);
    if (!invitation) return await this.reject(context, null, 'invalid');
    // Checked again inside the transaction; this read only spares the password hash on a request bound to fail.
    if (await this.deps.users.findByEmail(invitation.email)) throw accountExists();
    const passwordHash = await this.deps.passwords.hash(input.password);
    let result: AcceptResult;
    try {
      result = await this.deps.invitations.acceptWithNewAccount(
        invitation.id,
        { email: invitation.email, firstName: input.firstName, lastName: input.lastName, passwordHash },
        this.deps.now(),
        context.ip,
      );
    } catch (error) {
      // A concurrent sign-up with this email, or a concurrent Principal change: nothing was saved.
      if (isUniqueConstraintViolation(error)) throw new HttpError(409, 'The invitation could not be accepted. Try again.');
      throw error;
    }
    return await this.finish(result, invitation, context);
  }

  /** Adds the membership to the signed-in account, which must have the invited email. */
  /** `user` is the signed-in account, as loaded and checked by `requireAccess` for this request. */
  async join(user: User, token: string, context: RequestContext): Promise<InvitationAcceptedResponse> {
    const invitation = await this.usable(token);
    if (!invitation) return await this.reject(context, user.id, 'invalid');
    if (user.email !== invitation.email) {
      await this.deps.audit.record(context, {
        action: 'invitation.accept_failed',
        userId: user.id,
        workspaceId: invitation.workspaceId,
        meta: { invitationId: invitation.id, reason: 'email-mismatch' },
      });
      throw new HttpError(403, EMAIL_MISMATCH);
    }
    let result: AcceptResult;
    try {
      result = await this.deps.invitations.acceptForUser(invitation.id, user.id, this.deps.now(), context.ip);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) throw new HttpError(409, 'The invitation could not be accepted. Try again.');
      throw error;
    }
    return await this.finish(result, invitation, context);
  }

  private async usable(token: string): Promise<InvitationWithWorkspace | null> {
    const invitation = await this.deps.invitations.findByHash(sha256(token));
    if (invitation?.acceptedAt !== null || invitation.revokedAt !== null || invitation.sentAt === null) return null;
    if (invitation.workspace.archivedAt !== null) return null;
    return invitation.expiresAt > this.deps.now() ? invitation : null;
  }

  private async reject(context: RequestContext, userId: string | null, reason: string): Promise<never> {
    await this.deps.audit.record(context, { action: 'invitation.accept_failed', userId, meta: { reason } });
    throw new HttpError(400, INVALID_INVITATION);
  }

  private async finish(
    result: AcceptResult,
    invitation: Invitation,
    context: RequestContext,
  ): Promise<InvitationAcceptedResponse> {
    if (result.status === 'account-exists') throw accountExists();
    if (result.status === 'invalid') return await this.reject(context, null, 'invalid');
    if (result.status === 'ineligible') {
      await this.deps.audit.record(context, {
        action: 'invitation.accept_failed',
        userId: null,
        workspaceId: invitation.workspaceId,
        meta: { invitationId: invitation.id, reason: 'super-admin' },
      });
      throw new HttpError(409, SUPER_ADMIN_NO_WORKSPACE_ROLE);
    }
    if (result.status === 'seat-limit') {
      await this.deps.audit.record(context, {
        action: 'invitation.accept_failed',
        userId: null,
        workspaceId: invitation.workspaceId,
        meta: { invitationId: invitation.id, reason: 'seat-limit' },
      });
      throw seatLimitReached(NO_SEAT_TO_ACCEPT);
    }
    return { accepted: true, workspaceId: result.workspaceId };
  }
}
