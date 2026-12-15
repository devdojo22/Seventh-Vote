import { Router } from 'express';
import type { AuthenticationGuards } from '../../shared/middleware/authenticate.js';
import type { AuthorizationGuards } from '../../shared/middleware/authorize.js';
import type { RateLimiters } from '../../shared/middleware/rate-limit.js';
import type { WorkspaceController } from './workspace.controller.js';

export function createWorkspaceRouter(
  controller: WorkspaceController,
  authentication: AuthenticationGuards,
  authorization: AuthorizationGuards,
  limiters: RateLimiters,
): Router {
  const router = Router();
  const superAdmin = [authentication.requireAccess, authorization.requireSuperAdmin];
  const manager = [authentication.requireAccess, authorization.requireWorkspacePermission('manageMembers')];
  const member = [authentication.requireAccess, authorization.requireWorkspaceMember];
  const configurer = [authentication.requireAccess, authorization.requireWorkspacePermission('configureWorkspace')];

  router.get('/admin/workspaces', ...superAdmin, controller.listAll);
  router.post('/admin/workspaces', ...superAdmin, controller.create);
  router.post(
    '/admin/workspaces/:workspaceId/principal',
    ...superAdmin,
    limiters.invitationSendByAccount,
    controller.designatePrincipal,
  );
  router.put('/admin/workspaces/:workspaceId/seat-limit', ...superAdmin, controller.updateSeatLimit);
  router.post('/admin/workspaces/:workspaceId/archive', ...superAdmin, controller.archive);
  router.post('/admin/workspaces/:workspaceId/restore', ...superAdmin, controller.restore);
  router.delete('/admin/workspaces/:workspaceId', ...superAdmin, controller.deletePermanently);

  router.get('/workspaces/:workspaceId/members', ...manager, controller.listMembers);
  router.patch('/workspaces/:workspaceId/members/:userId', ...manager, controller.updateMember);
  router.delete('/workspaces/:workspaceId/members/:userId', ...manager, controller.removeMember);
  router.get('/workspaces/:workspaceId/invitations', ...manager, controller.listInvitations);
  router.post(
    '/workspaces/:workspaceId/invitations',
    ...manager,
    limiters.invitationSendByAccount,
    controller.inviteAffiliate,
  );
  router.delete('/workspaces/:workspaceId/invitations/:invitationId', ...manager, controller.revokeInvitation);
  router.get('/workspaces/:workspaceId/settings', ...member, controller.getSettings);
  router.put('/workspaces/:workspaceId/settings', ...configurer, controller.updateSettings);
  router.put('/workspaces/:workspaceId/council-profile', ...configurer, controller.updateCouncilProfile);
  return router;
}
