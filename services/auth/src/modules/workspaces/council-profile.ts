import { Prisma, type Workspace } from '@prisma/client';
import type { CouncilProfile } from '../../shared/types/api.types.js';
import type { AuditMeta } from '../audit/audit.types.js';
import { councilProfileSchema } from './workspace.validation.js';

export type CouncilProfileColumn = Pick<Workspace, 'councilProfile'>;

const SECTIONS = [
  'termLabel',
  'snapshotLabel',
  'snapshotNote',
  'rulesOfProcedure',
  'procedure',
  'research',
] as const satisfies readonly (keyof CouncilProfile)[];

/** A stored value this service can't read is treated as not set, like an unreadable vote action. */
export function councilProfileOf(workspace: CouncilProfileColumn): CouncilProfile | null {
  if (workspace.councilProfile === null) return null;
  const parsed = councilProfileSchema.safeParse(workspace.councilProfile);
  return parsed.success ? parsed.data : null;
}

export function toCouncilProfileColumn(
  profile: CouncilProfile | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (profile === null) return Prisma.DbNull;
  // Field by field, so the stored object holds only the validated fields.
  const { rulesOfProcedure, procedure, research } = profile;
  return {
    termLabel: profile.termLabel,
    snapshotLabel: profile.snapshotLabel,
    snapshotNote: profile.snapshotNote,
    rulesOfProcedure: rulesOfProcedure && {
      name: rulesOfProcedure.name,
      url: rulesOfProcedure.url,
      label: rulesOfProcedure.label,
    },
    procedure: {
      oneShotStakes: procedure.oneShotStakes && {
        title: procedure.oneShotStakes.title,
        body: procedure.oneShotStakes.body,
      },
      committeeReferralHint: procedure.committeeReferralHint,
      committeeChairHint: procedure.committeeChairHint,
      attendanceNote: procedure.attendanceNote,
      consentNote: procedure.consentNote,
    },
    research: { sourceCaveats: [...research.sourceCaveats], knownLimitations: research.knownLimitations },
  };
}

/**
 * Names the sections that changed (comma-separated, since audit meta is flat), never their text: the audit log
 * is not a copy of the profile.
 */
export function councilProfileAuditMeta(before: CouncilProfile | null, after: CouncilProfile | null): AuditMeta {
  const changed = SECTIONS.filter((section) => {
    if (before === null || after === null) return before !== after;
    return JSON.stringify(before[section]) !== JSON.stringify(after[section]);
  });
  return { cleared: after === null, changed: changed.join(',') };
}
