import { z } from 'zod';
import { COUNCIL_PROFILE_LIMITS as LIMITS, type CouncilProfileSettings } from './access-api';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${String(max)} characters.`);

/** One caveat per line; blank lines are ignored. */
export function caveatLines(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Flat, so every input registers by name. Pairs that belong together are checked together. */
export const councilProfileFormSchema = z
  .object({
    termLabel: text(LIMITS.termLabel),
    snapshotLabel: text(LIMITS.snapshotLabel),
    snapshotNote: text(LIMITS.snapshotNote),
    documentName: text(LIMITS.documentName),
    documentUrl: text(LIMITS.documentUrl),
    documentLabel: text(LIMITS.documentLabel),
    oneShotTitle: text(LIMITS.oneShotTitle),
    oneShotBody: text(LIMITS.oneShotBody),
    committeeReferralHint: text(LIMITS.hint),
    committeeChairHint: text(LIMITS.hint),
    attendanceNote: text(LIMITS.note),
    consentNote: text(LIMITS.note),
    sourceCaveats: z.string(),
    knownLimitations: text(LIMITS.knownLimitations),
  })
  .superRefine((values, ctx) => {
    const document = [values.documentName, values.documentUrl, values.documentLabel];
    if (document.some(Boolean)) {
      if (!values.documentName) {
        ctx.addIssue({
          code: 'custom',
          path: ['documentName'],
          message: 'Enter the document name.',
        });
      }
      if (!values.documentLabel) {
        ctx.addIssue({ code: 'custom', path: ['documentLabel'], message: 'Enter the link text.' });
      }
      if (!/^https:\/\/\S+$/.test(values.documentUrl)) {
        ctx.addIssue({
          code: 'custom',
          path: ['documentUrl'],
          message: 'Enter a full https:// link.',
        });
      }
    }
    if (Boolean(values.oneShotTitle) !== Boolean(values.oneShotBody)) {
      ctx.addIssue({
        code: 'custom',
        path: [values.oneShotTitle ? 'oneShotBody' : 'oneShotTitle'],
        message: 'Fill in both the title and the text, or neither.',
      });
    }
    const caveats = caveatLines(values.sourceCaveats);
    if (caveats.length > LIMITS.sourceCaveats) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceCaveats'],
        message: `Use at most ${String(LIMITS.sourceCaveats)} caveats.`,
      });
    }
    if (caveats.some((caveat) => caveat.length > LIMITS.sourceCaveat)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceCaveats'],
        message: `Keep each caveat to ${String(LIMITS.sourceCaveat)} characters.`,
      });
    }
  });

export type CouncilProfileFormValues = z.infer<typeof councilProfileFormSchema>;

export function toCouncilProfileFormValues(
  profile: CouncilProfileSettings | null,
): CouncilProfileFormValues {
  return {
    termLabel: profile?.termLabel ?? '',
    snapshotLabel: profile?.snapshotLabel ?? '',
    snapshotNote: profile?.snapshotNote ?? '',
    documentName: profile?.rulesOfProcedure?.name ?? '',
    documentUrl: profile?.rulesOfProcedure?.url ?? '',
    documentLabel: profile?.rulesOfProcedure?.label ?? '',
    oneShotTitle: profile?.procedure.oneShotStakes?.title ?? '',
    oneShotBody: profile?.procedure.oneShotStakes?.body ?? '',
    committeeReferralHint: profile?.procedure.committeeReferralHint ?? '',
    committeeChairHint: profile?.procedure.committeeChairHint ?? '',
    attendanceNote: profile?.procedure.attendanceNote ?? '',
    consentNote: profile?.procedure.consentNote ?? '',
    sourceCaveats: (profile?.research.sourceCaveats ?? []).join('\n'),
    knownLimitations: profile?.research.knownLimitations ?? '',
  };
}

/** The server takes single-line text, so a line break typed in a text area becomes a space. */
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

/** A form left entirely empty clears the profile (null): the workspace then shows neutral text. */
export function toCouncilProfile(values: CouncilProfileFormValues): CouncilProfileSettings | null {
  const profile: CouncilProfileSettings = {
    termLabel: oneLine(values.termLabel),
    snapshotLabel: oneLine(values.snapshotLabel),
    snapshotNote: oneLine(values.snapshotNote),
    rulesOfProcedure: values.documentUrl
      ? {
          name: oneLine(values.documentName),
          url: values.documentUrl.trim(),
          label: oneLine(values.documentLabel),
        }
      : null,
    procedure: {
      oneShotStakes: values.oneShotTitle
        ? { title: oneLine(values.oneShotTitle), body: oneLine(values.oneShotBody) }
        : null,
      committeeReferralHint: oneLine(values.committeeReferralHint),
      committeeChairHint: oneLine(values.committeeChairHint),
      attendanceNote: oneLine(values.attendanceNote),
      consentNote: oneLine(values.consentNote),
    },
    research: {
      sourceCaveats: caveatLines(values.sourceCaveats).map(oneLine),
      knownLimitations: oneLine(values.knownLimitations),
    },
  };
  return Object.values(values).every((value) => value.trim() === '') ? null : profile;
}
