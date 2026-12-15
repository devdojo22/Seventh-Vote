import { plural } from '@/lib/plural';
import { ABSTENTION_RULE_PRESENT, abstentionsCountTowardBlock } from './abstention-rule';
import {
  WHIP_GROUPS,
  type Direction,
  type MemberRow,
  type SessionAnalysis,
  type StanceLabel,
  type WhipGroup,
} from '@/types/simulation';

const SIDE = {
  support: { with: 'yes', against: 'no', goal: 'pass', verb: 'to pass' },
  oppose: { with: 'to block', against: 'to pass', goal: 'block', verb: 'to block' },
} as const;

const GROUP_STANCE: Record<Direction, Record<Exclude<WhipGroup, 'notVoting'>, StanceLabel>> = {
  support: {
    firm: 'Strong Support',
    leaning: 'Lean Support',
    undecided: 'Undecided',
    abstaining: 'Abstain',
    leaningAgainst: 'Lean Oppose',
    firmAgainst: 'Strong Oppose',
  },
  oppose: {
    firm: 'Strong Oppose',
    leaning: 'Lean Oppose',
    undecided: 'Undecided',
    abstaining: 'Abstain',
    leaningAgainst: 'Lean Support',
    firmAgainst: 'Strong Support',
  },
};

export interface WhipGroupView {
  key: WhipGroup;
  label: string;
  stance: StanceLabel | null;
  rows: MemberRow[];
  countsTowardGoal: boolean;
}

function groupLabel(group: WhipGroup, direction: Direction): string {
  const side = SIDE[direction];
  switch (group) {
    case 'firm':
      return `Firm ${side.with}`;
    case 'leaning':
      return `Leaning ${side.with}`;
    case 'undecided':
      return 'Undecided';
    case 'abstaining':
      return 'Abstaining';
    case 'leaningAgainst':
      return `Leaning ${side.against}`;
    case 'firmAgainst':
      return `Firm ${side.against}`;
    case 'notVoting':
      return 'Not voting';
  }
}

export function whipGroups(analysis: SessionAnalysis): WhipGroupView[] {
  const { whip, direction } = analysis;
  const abstainersBlock = abstentionsCountTowardBlock(analysis);
  return WHIP_GROUPS.filter((key) => key !== 'abstaining' || whip.groups.abstaining.length > 0).map(
    (key) => ({
      key,
      label: groupLabel(key, direction),
      stance: key === 'notVoting' ? null : GROUP_STANCE[direction][key],
      rows: whip.groups[key],
      countsTowardGoal:
        (key === 'notVoting' && whip.structural > 0) || (key === 'abstaining' && abstainersBlock),
    }),
  );
}

export interface WhipStat {
  key: 'secured' | 'likely' | 'needed' | 'cushion';
  label: string;
  value: number;
}

export function whipStats({ whip }: SessionAnalysis): WhipStat[] {
  return [
    { key: 'secured', label: 'Secured', value: whip.secured },
    { key: 'likely', label: 'Likely', value: whip.likely },
    { key: 'needed', label: 'Still needed', value: whip.needed },
    { key: 'cushion', label: 'To spare', value: whip.cushion },
  ];
}

const votes = (n: number) => `${String(n)} vote${plural(n)}`;

export function whipCopy(analysis: SessionAnalysis): { title: string; desc: string } {
  const { whip, direction, outcome, quorum } = analysis;
  const side = SIDE[direction];
  const leaning = whip.groups.leaning.length;
  const counted = `${votes(whip.likely)} counted ${side.verb} against a target of ${String(whip.target)}`;
  const noQuorum =
    outcome === 'no_quorum' && quorum
      ? ` There is no quorum (${String(quorum.present)} of ${String(quorum.required)} present), so the body can’t act until more members attend.`
      : '';

  switch (whip.status) {
    case 'secured':
      return {
        title: `Secured: firm votes reach ${String(whip.target)}`,
        desc: `${counted}. Firm votes alone meet the target${whip.cushion ? `, with ${votes(whip.cushion)} to spare` : ''}; no flips are needed.${noQuorum}`,
      };
    case 'likely': {
      const abstaining = abstentionsCountTowardBlock(analysis) ? whip.groups.abstaining.length : 0;
      const parts =
        abstaining > 0
          ? `${String(whip.secured)} firm, ${String(leaning)} leaning and ${String(abstaining)} abstaining`
          : `${String(whip.secured)} firm and ${String(leaning)} leaning`;
      return {
        title: `Likely to ${side.goal}, but it rests on leaners`,
        desc: `${counted}: ${parts}. Losing ${votes(whip.cushion + 1)} drops below the target, so lock in the leaners.${noQuorum}`,
      };
    }
    case 'short':
      return {
        title: `${votes(whip.needed)} short of ${String(whip.target)}`,
        desc: `${counted}. The flip path below is the shortest route: the ${String(whip.needed)} most movable member${plural(whip.needed)} not yet on side.${noQuorum}`,
      };
    case 'unreachable':
      return {
        title: `The target of ${String(whip.target)} can’t be reached`,
        desc: `${counted}. Even if every movable present member came over, it would still fall short.${noQuorum}`,
      };
    case 'consent':
      return {
        title: 'Consent item: there is no count to whip',
        desc: 'One objection removes the item from consent; see the objection risk instead.',
      };
  }
}

export function structuralNote({ whip, direction }: SessionAnalysis): string | null {
  if (whip.structural === 0) return null;
  const n = whip.structural;
  return `${String(n)} member${plural(n)} not voting ${n === 1 ? 'counts' : 'count'} toward the ${direction === 'oppose' ? 'block' : 'goal'}: they can’t vote yes.`;
}

export function showsFlipPath({ whip }: SessionAnalysis): boolean {
  return whip.status === 'short' || whip.status === 'unreachable';
}

const METHOD_NOTE =
  'Secured counts firm votes only; likely adds leaning members. The flip path takes undecided members first, then those leaning against, most movable first.';
const MOVABILITY_NOTE = 'Movability is a prioritization aid, not a probability.';

/** How abstaining members were counted, when there are any. */
function abstainingNote(analysis: SessionAnalysis): string | null {
  if (analysis.whip.groups.abstaining.length === 0) return null;
  if (abstentionsCountTowardBlock(analysis)) {
    return 'Abstaining members count toward the block as likely, not secured, votes, so they are not in the flip path.';
  }
  return analysis.abstentions.rule === ABSTENTION_RULE_PRESENT
    ? 'Abstaining members are counted like undecided ones (present, not voting yes) and are in the flip path with them.'
    : 'This session counted abstaining members like undecided ones, in the flip path with them.';
}

export function whipFootnote(analysis: SessionAnalysis): string {
  return [structuralNote(analysis), METHOD_NOTE, abstainingNote(analysis), MOVABILITY_NOTE]
    .filter((part) => part !== null)
    .join(' ');
}

export const NO_FLIP_PATH = {
  title: 'No present member can be moved toward this side.',
  body: 'Change attendance or the action type, or build support before the vote.',
} as const;
