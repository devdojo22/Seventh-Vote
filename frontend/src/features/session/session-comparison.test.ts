// M5/05: the comparison panel's vote entry, member resolution and words. The comparison itself is counted
// on the server (services/api/simulation/tests/test_voting.py CompareVotesTests).
import { describe, expect, it } from 'vitest';
import type { ServerComparison } from '@/features/simulation/simulation-api';
import { ResponseContractError } from '@/lib/api/http';
import { ORDINARY, dana, eli, fay, members, sessionRun } from '@/test/session-fixtures';
import { toSessionAnalysis } from './session-analysis';
import {
  accuracyText,
  comparisonByMember,
  comparisonHeadline,
  completeVotes,
  initialVotes,
  missingVotes,
  toSessionComparison,
} from './session-comparison';

const analysis = toSessionAnalysis(sessionRun(), members, [ORDINARY]);

function serverComparison(overrides: Partial<ServerComparison> = {}): ServerComparison {
  return {
    rule: { id: 'ordinary', label: ORDINARY.label },
    members: [
      { memberId: dana.uuid, predicted: 'yes', actual: 'yes', result: 'match' },
      { memberId: eli.uuid, predicted: 'undecided', actual: 'no', result: 'no_call' },
      { memberId: fay.uuid, predicted: 'recused', actual: 'recused', result: 'not_voting' },
    ],
    summary: { called: 1, matched: 1, missed: 0, noCall: 1, attendanceChanged: 0, accuracy: 1 },
    predicted: { yes: 1, no: 0, abstain: 0, undecided: 1, outcome: 'fails' },
    actual: {
      yes: 1,
      no: 1,
      abstain: 0,
      absent: 0,
      recused: 1,
      present: 2,
      threshold: { ...analysis.threshold },
      outcome: 'fails',
    },
    outcomeMatched: true,
    ...overrides,
  };
}

describe('vote entry', () => {
  it('starts from the session attendance, present members blank', () => {
    expect(initialVotes(analysis)).toEqual({
      [dana.uuid]: '',
      [eli.uuid]: '',
      [fay.uuid]: 'recused',
    });
  });

  it('is complete only when every member has a vote', () => {
    const votes = initialVotes(analysis);
    expect([missingVotes(votes), completeVotes(votes)]).toEqual([2, null]);
    const filled = { ...votes, [dana.uuid]: 'yes' as const, [eli.uuid]: 'abstain' as const };
    expect(missingVotes(filled)).toBe(0);
    expect(completeVotes(filled)).toEqual({
      [dana.uuid]: 'yes',
      [eli.uuid]: 'abstain',
      [fay.uuid]: 'recused',
    });
  });
});

describe('toSessionComparison', () => {
  it('resolves members to the session rows', () => {
    const c = toSessionComparison(serverComparison(), analysis);
    expect(c.members.map((m) => [m.row.member.id, m.result])).toEqual([
      ['dana', 'match'],
      ['eli', 'no_call'],
      ['fay', 'not_voting'],
    ]);
    expect(comparisonByMember(c).get('dana')?.actual).toBe('yes');
    expect(comparisonByMember(null).size).toBe(0);
  });

  it.each([
    ['another action type', { rule: { id: 'censure', label: 'Censure' } }],
    ['a missing member', { members: serverComparison().members.slice(1) }],
    [
      'an unknown member',
      {
        members: [
          ...serverComparison().members.slice(1),
          { memberId: 'nobody', predicted: 'yes', actual: 'yes', result: 'match' },
        ],
      },
    ],
  ] as [string, Partial<ServerComparison>][])('rejects %s', (_, overrides) => {
    expect(() => toSessionComparison(serverComparison(overrides), analysis)).toThrow(
      ResponseContractError,
    );
  });
});

describe('comparison words', () => {
  it('says whether the projection was right, and the accuracy', () => {
    const right = toSessionComparison(serverComparison(), analysis);
    expect(comparisonHeadline(right)).toBe('The projection was right: the item fails');
    expect(accuracyText(right)).toBe('100% of called members (1 of 1)');

    const wrong = toSessionComparison(
      serverComparison({
        outcomeMatched: false,
        predicted: { yes: 2, no: 0, abstain: 0, undecided: 0, outcome: 'passes' },
      }),
      analysis,
    );
    expect(comparisonHeadline(wrong)).toBe(
      'The projection was wrong: predicted it passes, but it fails',
    );
  });

  it('has no accuracy when nobody was called', () => {
    const c = toSessionComparison(
      serverComparison({
        summary: {
          called: 0,
          matched: 0,
          missed: 0,
          noCall: 2,
          attendanceChanged: 0,
          accuracy: null,
        },
      }),
      analysis,
    );
    expect(accuracyText(c)).toBe('No member was called, so there is no accuracy to report.');
  });
});
