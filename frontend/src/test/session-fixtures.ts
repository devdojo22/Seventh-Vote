import type { ServerSessionAnalysis, SessionRun } from '@/features/simulation/simulation-api';
import type { ActionRule, SessionInput } from '@/types/simulation';
import { makeAnswer, makeMember } from './factories';

export const SESSION_INPUT: SessionInput = {
  title: 'Data center moratorium',
  desc: 'A 12-month pause on permits.',
  category: 'mlgw_utilities',
  actionType: 'ordinary',
  committee: 'Public Works',
  committeeChair: '',
  fiscal: 'neutral',
  ask: 'Approval',
  impact: 'citywide',
  priority: 'no',
  districts: [],
  attendance: {},
};

export const ORDINARY: ActionRule = {
  id: 'ordinary',
  label: 'Ordinary ordinance or resolution',
  basis: 'full',
  needed: 2,
  verified: true,
  note: '',
};

export const dana = makeMember('dana');
export const eli = makeMember('eli');
export const fay = makeMember('fay');
export const members = [dana, eli, fay];

export function serverAnalysis(
  overrides: Partial<ServerSessionAnalysis> = {},
): ServerSessionAnalysis {
  return {
    rule: { id: 'ordinary', label: ORDINARY.label },
    direction: 'support',
    threshold: {
      ruleId: 'ordinary',
      basis: 'full',
      verified: true,
      needed: 2,
      denominator: 3,
      reachable: true,
      label: '2 of 3',
      note: '',
      abstentions: 0,
    },
    target: 2,
    goalCount: 1,
    whip: {
      target: 2,
      secured: 0,
      likely: 1,
      structural: 0,
      needed: 1,
      cushion: 0,
      status: 'short',
      groups: {
        firm: [],
        leaning: [dana.uuid],
        undecided: [eli.uuid],
        abstaining: [],
        leaningAgainst: [],
        firmAgainst: [],
        notVoting: [fay.uuid],
      },
      flipPath: [eli.uuid],
    },
    outcome: 'short',
    quorum: { required: 2, present: 2, met: true },
    present: 2,
    notVoting: 1,
    tally: {
      'Strong Oppose': 0,
      'Lean Oppose': 0,
      Undecided: 1,
      Abstain: 0,
      'Lean Support': 1,
      'Strong Support': 0,
      notVoting: 1,
    },
    breakdown: { solid: 0, persuadable: 2, counter: 0 },
    pivotal: { mode: 'reach', candidates: [{ memberId: eli.uuid, priority: 90 }] },
    outreach: [eli.uuid],
    consentObjectors: [eli.uuid],
    movability: { [dana.uuid]: 65, [eli.uuid]: 90 },
    evidenceGap: { members: [], decisive: false },
    abstentions: { members: [], rule: 'present' },
    order: [dana.uuid, eli.uuid, fay.uuid],
    ...overrides,
  };
}

export function sessionRun(
  analysis: ServerSessionAnalysis = serverAnalysis(),
  attendance: SessionRun['attendance'] = { [fay.uuid]: 'recused' },
): SessionRun {
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    status: 'done',
    error: '',
    agenda: { title: 'Item', description: 'Details' },
    answers: [makeAnswer(dana, 'Lean Support'), makeAnswer(eli, 'Undecided')],
    failures: [],
    voteRules: null,
    attendance,
    analysis,
    createdAt: '2026-11-25T00:00:00Z',
  };
}
