// M5/06: the server's session analysis resolved for the UI. The vote math itself is tested on the server
// (services/api/simulation/tests/test_voting.py); these pin the member resolution and the contract checks.
import { describe, expect, it } from 'vitest';
import type { SessionRun } from '@/features/simulation/simulation-api';
import { ResponseContractError } from '@/lib/api/http';
import {
  ORDINARY,
  dana,
  eli,
  fay,
  members,
  serverAnalysis,
  sessionRun,
} from '@/test/session-fixtures';
import type { ActionRule } from '@/types/simulation';
import { movabilityOf, toSessionAnalysis } from './session-analysis';

describe('toSessionAnalysis', () => {
  it('resolves members in the server order with their participation', () => {
    const a = toSessionAnalysis(sessionRun(), members, [ORDINARY]);
    expect(a.rows.map((r) => [r.member.id, r.participation])).toEqual([
      ['dana', 'present'],
      ['eli', 'present'],
      ['fay', 'recused'],
    ]);
    expect(a.voting.map((r) => r.stance)).toEqual(['Lean Support', 'Undecided']);
    expect(a.rule).toBe(ORDINARY);
  });

  it('takes the counts and outcome from the server as they are', () => {
    const a = toSessionAnalysis(sessionRun(), members, [ORDINARY]);
    expect([a.target, a.goalCount, a.outcome, a.notVoting]).toEqual([2, 1, 'short', 1]);
    expect(a.quorum).toEqual({ required: 2, present: 2, met: true });
  });

  it('resolves pivotal, outreach, whip and evidence-gap members', () => {
    const a = toSessionAnalysis(sessionRun(), members, [ORDINARY]);
    expect(a.pivot.candidates.map((c) => [c.row.member.id, c.priority])).toEqual([['eli', 90]]);
    expect(a.lobby.map((r) => r.member.id)).toEqual(['eli']);
    expect(a.whip.flipPath.map((r) => r.member.id)).toEqual(['eli']);
    expect(a.whip.groups.notVoting.map((r) => r.member.id)).toEqual(['fay']);
    expect(a.whip.status).toBe('short');
  });

  it('keys movability by the app member id', () => {
    const a = toSessionAnalysis(sessionRun(), members, [ORDINARY]);
    expect(a.movability).toEqual({ dana: 65, eli: 90 });
    expect(movabilityOf(a, a.voting[1]!)).toBe(90);
  });

  it('shapes the tally as shares of every member', () => {
    const a = toSessionAnalysis(sessionRun(), members, [ORDINARY]);
    const byKey = Object.fromEntries(a.tally.map((s) => [s.key, s]));
    expect(byKey['Lean Support']?.count).toBe(1);
    expect(byKey['not-voting']?.count).toBe(1);
    expect(byKey['not-voting']?.widthPct).toBeCloseTo(100 / 3);
  });

  it('shows a session with nobody present', () => {
    const empty = serverAnalysis({
      present: 0,
      notVoting: 3,
      goalCount: 0,
      outcome: 'no_quorum',
      quorum: { required: 2, present: 0, met: false },
      pivotal: { mode: 'none', candidates: [] },
      outreach: [],
      consentObjectors: [],
      movability: {},
      whip: {
        ...serverAnalysis().whip,
        groups: {
          ...serverAnalysis().whip.groups,
          leaning: [],
          undecided: [],
          notVoting: [dana.uuid, eli.uuid, fay.uuid],
        },
        flipPath: [],
        status: 'unreachable',
      },
    });
    const run = {
      ...sessionRun(empty, { [dana.uuid]: 'absent', [eli.uuid]: 'absent', [fay.uuid]: 'recused' }),
      answers: [],
    };
    const a = toSessionAnalysis(run, members, [ORDINARY]);
    expect(a.voting).toEqual([]);
    expect(a.outcome).toBe('no_quorum');
  });

  describe('rejects a response that does not line up', () => {
    const cases: [string, () => SessionRun, readonly ActionRule[]][] = [
      [
        'an unknown member',
        () => sessionRun(serverAnalysis({ order: [dana.uuid, eli.uuid, 'nobody'] })),
        [ORDINARY],
      ],
      [
        'an unknown action type',
        () => sessionRun(serverAnalysis({ rule: { id: 'censure', label: 'Censure' } })),
        [ORDINARY],
      ],
      [
        'a missing movability',
        () => sessionRun(serverAnalysis({ movability: { [dana.uuid]: 65 } })),
        [ORDINARY],
      ],
      ['a wrong present count', () => sessionRun(serverAnalysis({ present: 3 })), [ORDINARY]],
      [
        'an absent member listed as voting',
        () => sessionRun(serverAnalysis({ outreach: [fay.uuid] })),
        [ORDINARY],
      ],
      [
        'a member neither answering nor in attendance',
        () => sessionRun(serverAnalysis(), {}),
        [ORDINARY],
      ],
      [
        'a member both answering and absent',
        () => sessionRun(serverAnalysis(), { [fay.uuid]: 'recused', [dana.uuid]: 'absent' }),
        [ORDINARY],
      ],
    ];
    it.each(cases)('%s', (_, run, rules) => {
      expect(() => toSessionAnalysis(run(), members, rules)).toThrow(ResponseContractError);
    });
  });
});
