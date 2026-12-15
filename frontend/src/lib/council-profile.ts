import type {
  ActionVoteRule,
  CouncilProfileSettings,
  VoteRules,
} from '@/features/access/access-api';
import { DEFAULT_PROCEDURE, fractionOf } from '@/lib/simulation/thresholds';
import type { CouncilConfig } from '@/types/council';
import type { Member } from '@/types/member';
import type { ActionRule, SessionInput, VoteProcedure } from '@/types/simulation';

export type SessionDefaults = Omit<SessionInput, 'districts' | 'attendance'>;

export interface CouncilProfile {
  config: CouncilConfig;
  rules: ActionRule[];
  procedure: VoteProcedure;
  sessionDefaults: SessionDefaults;
}

type SavedVoteRules = Pick<
  VoteRules,
  'bodySize' | 'majorityThreshold' | 'actions' | 'recusal' | 'tieBreak'
>;

export interface WorkspaceInfo {
  name: string;
  voteRules: SavedVoteRules | null;
  /** The workspace's own display text, from the auth service; null: neutral text. */
  councilProfile: CouncilProfileSettings | null;
}

// Every workspace starts from an empty agenda item: no council's own item is built in.
const SESSION_DEFAULTS: SessionDefaults = {
  title: '',
  desc: '',
  category: 'economic_development_pilots',
  ask: 'Approval',
  actionType: 'ordinary',
  fiscal: 'neutral',
  impact: 'citywide',
  priority: 'no',
  committee: '',
  committeeChair: '',
};

const ORDINARY = {
  id: 'ordinary',
  label: 'Ordinary ordinance or resolution',
  basis: 'full',
} as const;

function inferredOrdinaryRule(seatCount: number): ActionRule {
  return {
    ...ORDINARY,
    needed: Math.floor(seatCount / 2) + 1,
    verified: false,
    note: 'Working inference only · a majority of seats until this workspace’s vote rules are set',
  };
}

export function toActionRule(action: ActionVoteRule, seatCount: number): ActionRule {
  const base = { id: action.id, label: action.label, verified: action.verified, note: action.note };
  const { threshold } = action;
  switch (threshold.type) {
    case 'count':
      return { ...base, basis: 'full', needed: threshold.needed };
    case 'fraction':
      return threshold.of === 'seats'
        ? {
            ...base,
            basis: 'full',
            needed: fractionOf(seatCount, threshold.numerator, threshold.denominator),
          }
        : {
            ...base,
            basis: 'present',
            fraction: { numerator: threshold.numerator, denominator: threshold.denominator },
          };
    case 'present_majority':
      return { ...base, basis: 'present' };
    case 'consent':
      return { ...base, basis: 'consent' };
  }
}

const isPositiveWhole = (n: number) => Number.isInteger(n) && n >= 1;

export function isUsableAction(action: ActionVoteRule): boolean {
  if (!action.id || action.id === ORDINARY.id || !action.label) return false;
  const { threshold } = action;
  switch (threshold.type) {
    case 'count':
      return isPositiveWhole(threshold.needed);
    case 'fraction':
      return (
        isPositiveWhole(threshold.numerator) &&
        isPositiveWhole(threshold.denominator) &&
        threshold.numerator <= threshold.denominator
      );
    case 'present_majority':
    case 'consent':
      return true;
  }
}

function usableActions(actions: readonly ActionVoteRule[]): ActionVoteRule[] {
  const seen = new Set<string>();
  return actions.filter((action) => {
    if (!isUsableAction(action) || seen.has(action.id)) return false;
    seen.add(action.id);
    return true;
  });
}

function savedRules(seatCount: number, voteRules: SavedVoteRules): ActionRule[] {
  return [
    {
      ...ORDINARY,
      needed: voteRules.majorityThreshold,
      verified: true,
      note: 'From this workspace’s vote rules',
    },
    ...usableActions(voteRules.actions).map((action) => toActionRule(action, seatCount)),
  ];
}

function inferredRules(seatCount: number): ActionRule[] {
  return [
    inferredOrdinaryRule(seatCount),
    {
      id: 'defer_drop',
      label: 'Defer or drop item',
      basis: 'present',
      verified: false,
      note: 'Working inference only · majority of members present',
    },
    {
      id: 'consent',
      label: 'Consent-routed item',
      basis: 'consent',
      verified: false,
      note: 'Working inference only · one objection removes the item from consent',
    },
  ];
}

export function actionRulesFor(voteRules: SavedVoteRules | null, seatCount: number): ActionRule[] {
  return voteRules ? savedRules(seatCount, voteRules) : inferredRules(seatCount);
}

export const NEUTRAL_COUNCIL_TEXT = {
  snapshotLabel: 'Workspace dossiers',
  snapshotNote: 'Runs against this workspace’s dossiers.',
  attendanceNote:
    'Absent and recused members are excluded from “majority present” math. Full-membership thresholds stay fixed.',
  consentNote:
    'Any one member may pull an item from consent for normal handling. Focus on objection risk, not a passage count.',
} as const;

/** Text the workspace left empty falls back to the neutral wording. */
function orNeutral(text: string | undefined, neutral: string): string {
  return text?.trim() ? text : neutral;
}

export function councilConfigFor(seatCount: number, workspace: WorkspaceInfo): CouncilConfig {
  const profile = workspace.councilProfile;
  const rules = profile?.rulesOfProcedure ?? null;
  return {
    councilName: workspace.name,
    seatCount,
    termLabel: profile?.termLabel ?? '',
    snapshotLabel: orNeutral(profile?.snapshotLabel, NEUTRAL_COUNCIL_TEXT.snapshotLabel),
    snapshotNote: orNeutral(profile?.snapshotNote, NEUTRAL_COUNCIL_TEXT.snapshotNote),
    rulesOfProcedure: rules && { id: 'rules-of-procedure', ...rules },
    procedure: {
      oneShotStakes: profile?.procedure.oneShotStakes ?? null,
      committeeReferralHint: profile?.procedure.committeeReferralHint ?? '',
      committeeChairHint: profile?.procedure.committeeChairHint ?? '',
      attendanceNote: orNeutral(
        profile?.procedure.attendanceNote,
        NEUTRAL_COUNCIL_TEXT.attendanceNote,
      ),
      consentNote: orNeutral(profile?.procedure.consentNote, NEUTRAL_COUNCIL_TEXT.consentNote),
    },
    research: {
      sourceCaveats: profile?.research.sourceCaveats ?? [],
      knownLimitations: profile?.research.knownLimitations ?? '',
    },
  };
}

export function councilProfile(members: Member[], workspace: WorkspaceInfo): CouncilProfile {
  const { voteRules } = workspace;
  const seatCount = voteRules?.bodySize ?? members.length;
  return {
    config: councilConfigFor(seatCount, workspace),
    rules: actionRulesFor(voteRules, seatCount),
    procedure: voteRules
      ? { recusal: voteRules.recusal, tieBreak: voteRules.tieBreak }
      : DEFAULT_PROCEDURE,
    sessionDefaults: SESSION_DEFAULTS,
  };
}
