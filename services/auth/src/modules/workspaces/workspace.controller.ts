import type { Request, RequestHandler, Response } from 'express';
import { HttpError } from '../../shared/errors/http-error.js';
import { requestContext } from '../../shared/http/request-context.js';
import { accessClaims } from '../../shared/middleware/authenticate.js';
import { workspaceAccess } from '../../shared/middleware/authorize.js';
import { parseBody } from '../../shared/validation/parse-body.js';
import { manageableInvitationRoles } from './workspace-permissions.js';
import type { WorkspaceService } from './workspace.service.js';
import {
  createWorkspaceSchema,
  deleteWorkspaceSchema,
  designatePrincipalSchema,
  idParamSchema,
  inviteAffiliateSchema,
  updateMemberSchema,
  updateCouncilProfileSchema,
  updateSeatLimitSchema,
  updateSettingsSchema,
} from './workspace.validation.js';

export interface WorkspaceController {
  create: RequestHandler;
  listAll: RequestHandler;
  designatePrincipal: RequestHandler;
  updateSeatLimit: RequestHandler;
  archive: RequestHandler;
  restore: RequestHandler;
  deletePermanently: RequestHandler;
  listMembers: RequestHandler;
  inviteAffiliate: RequestHandler;
  listInvitations: RequestHandler;
  revokeInvitation: RequestHandler;
  updateMember: RequestHandler;
  removeMember: RequestHandler;
  getSettings: RequestHandler;
  updateSettings: RequestHandler;
  updateCouncilProfile: RequestHandler;
}

function idParam(req: Request, name: string): string {
  const parsed = idParamSchema.safeParse(req.params[name]);
  if (!parsed.success) throw new HttpError(400, `Invalid ${name}`);
  return parsed.data;
}

export function createWorkspaceController(workspaces: WorkspaceService): WorkspaceController {
  return {
    create: async (req: Request, res: Response) => {
      const input = parseBody(createWorkspaceSchema, req.body);
      res.status(201).json(await workspaces.create(accessClaims(req).sub, input, requestContext(req)));
    },

    listAll: async (_req: Request, res: Response) => {
      res.json(await workspaces.listOverview());
    },

    designatePrincipal: async (req: Request, res: Response) => {
      const input = parseBody(designatePrincipalSchema, req.body);
      const result = await workspaces.designatePrincipal(
        accessClaims(req).sub,
        idParam(req, 'workspaceId'),
        input,
        requestContext(req),
      );
      res.status(result.status === 'invited' ? 202 : 200).json(result);
    },

    updateSeatLimit: async (req: Request, res: Response) => {
      const input = parseBody(updateSeatLimitSchema, req.body);
      res.json(
        await workspaces.updateSeatLimit(accessClaims(req).sub, idParam(req, 'workspaceId'), input, requestContext(req)),
      );
    },

    archive: async (req: Request, res: Response) => {
      await workspaces.archive(accessClaims(req).sub, idParam(req, 'workspaceId'), requestContext(req));
      res.status(204).end();
    },

    restore: async (req: Request, res: Response) => {
      await workspaces.restore(accessClaims(req).sub, idParam(req, 'workspaceId'), requestContext(req));
      res.status(204).end();
    },

    deletePermanently: async (req: Request, res: Response) => {
      const { confirmSlug } = parseBody(deleteWorkspaceSchema, req.body);
      await workspaces.deletePermanently(
        accessClaims(req).sub,
        idParam(req, 'workspaceId'),
        confirmSlug,
        requestContext(req),
      );
      res.status(204).end();
    },

    listMembers: async (req: Request, res: Response) => {
      res.json(await workspaces.listMembers(workspaceAccess(req).workspaceId));
    },

    inviteAffiliate: async (req: Request, res: Response) => {
      const input = parseBody(inviteAffiliateSchema, req.body);
      const invitation = await workspaces.inviteAffiliate(
        accessClaims(req).sub,
        workspaceAccess(req).workspaceId,
        input,
        requestContext(req),
      );
      res.status(201).json(invitation);
    },

    listInvitations: async (req: Request, res: Response) => {
      const access = workspaceAccess(req);
      res.json(await workspaces.listInvitations(access.workspaceId, manageableInvitationRoles(access.grant)));
    },

    revokeInvitation: async (req: Request, res: Response) => {
      const access = workspaceAccess(req);
      await workspaces.revokeInvitation(
        accessClaims(req).sub,
        access.workspaceId,
        idParam(req, 'invitationId'),
        manageableInvitationRoles(access.grant),
        requestContext(req),
      );
      res.status(204).end();
    },

    updateMember: async (req: Request, res: Response) => {
      const { canEditDossiers, canApproveDossiers } = parseBody(updateMemberSchema, req.body);
      res.json(
        await workspaces.setDossierGrants(
          accessClaims(req).sub,
          workspaceAccess(req).workspaceId,
          idParam(req, 'userId'),
          {
            ...(canEditDossiers === undefined ? {} : { canEditDossiers }),
            ...(canApproveDossiers === undefined ? {} : { canApproveDossiers }),
          },
          requestContext(req),
        ),
      );
    },

    removeMember: async (req: Request, res: Response) => {
      await workspaces.removeMember(
        accessClaims(req).sub,
        workspaceAccess(req).workspaceId,
        idParam(req, 'userId'),
        requestContext(req),
      );
      res.status(204).end();
    },

    getSettings: async (req: Request, res: Response) => {
      const access = workspaceAccess(req);
      res.json(await workspaces.getSettings(access.workspaceId, access.permissions.configureWorkspace));
    },

    updateSettings: async (req: Request, res: Response) => {
      const { voteRules, expectedUpdatedAt } = parseBody(updateSettingsSchema, req.body);
      res.json(
        await workspaces.updateVoteRules(
          accessClaims(req).sub,
          workspaceAccess(req).workspaceId,
          voteRules,
          expectedUpdatedAt,
          requestContext(req),
        ),
      );
    },

    updateCouncilProfile: async (req: Request, res: Response) => {
      const { councilProfile, expectedUpdatedAt } = parseBody(updateCouncilProfileSchema, req.body);
      res.json(
        await workspaces.updateCouncilProfile(
          accessClaims(req).sub,
          workspaceAccess(req).workspaceId,
          councilProfile,
          expectedUpdatedAt,
          requestContext(req),
        ),
      );
    },
  };
}
