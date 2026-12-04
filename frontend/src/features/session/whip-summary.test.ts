// M5/03: the whip panel's words and groups, from a resolved server analysis.
import { describe, expect, it } from 'vitest';
import type { ServerSessionAnalysis } from '@/features/simulation/simulation-api';
import { ORDINARY, members, serverAnalysis, sessionRun } from '@/test/session-fixtures';
import { toSessionAnalysis } from './session-analysis';
import { structuralNote, whipCopy, whipGroups, whipStats } from './whip-summary';

type Whip = ServerSessionAnalysis['whip'];

function analysisWith(whip: Partial<Whip> = {}, overrides: Partial<ServerSessionAnalysis> = {}) {
  const base = serverAnalysis(overrides);
  return toSessionAnalysis(sessionRun({ ...base, whip: { ...base.whip, ...whip } }), members, [
    ORDINARY,
  ]);
}

describe('whipGroups', () => {
  it('labels every group from the requested side, in order', () => {
    const groups = whipGroups(analysisWith());
    expect(groups.map((g) => g.label)).toEqual([
      'Firm yes',
      'Leaning yes',
      'Undecided',
      'Leaning no',
      'Firm no',
      'Not voting',
    ]);
    expect(groups.find((g) => g.key === 'leaning')?.rows.map((r) => r.member.id)).toEqual(['dana']);
    expect(groups.find((g) => g.key === 'leaning')?.stance).toBe('Lean Support');
    expect(groups.find((g) => g.key === 'notVoting')?.stance).toBeNull();
  });

  it('flips labels and colors when blocking, and marks members who count toward the block', () => {
    const groups = whipGroups(analysisWith({ structural: 1 }, { direction: 'oppose' }));
    expect(groups.map((g) => g.label).slice(0, 2)).toEqual(['Firm to block', 'Leaning to block']);
    expect(groups.find((g) => g.key === 'leaning')?.stance).toBe('Lean Oppose');
    expect(groups.find((g) => g.key === 'notVoting')?.countsTowardGoal).toBe(true);
  });
});

describe('whipStats', () => {
  it('shows the server counts as they are', () => {
    const stats = whipStats(analysisWith({ secured: 3, likely: 5, needed: 2, cushion: 0 }));
    expect(stats.map((s) => [s.key, s.value])).toEqual([
      ['secured', 3],
      ['likely', 5],
      ['needed', 2],
      ['cushion', 0],
    ]);
  });
});

describe('whipCopy', () => {
  it('short: names the votes still needed', () => {
    expect(whipCopy(analysisWith()).title).toBe('1 vote short of 2');
  });

  it('secured: says no flips are needed and the margin', () => {
    const { title, desc } = whipCopy(
      analysisWith({ status: 'secured', secured: 3, likely: 3, needed: 0, cushion: 1 }),
    );
    expect(title).toBe('Secured: firm votes reach 2');
    expect(desc).toContain('with 1 vote to spare');
  });

  it('likely: warns how many lost leaners drop it below the target', () => {
    const { title, desc } = whipCopy(
      analysisWith({ status: 'likely', secured: 0, likely: 2, needed: 0, cushion: 0 }),
    );
    expect(title).toBe('Likely to pass, but it rests on leaners');
    expect(desc).toContain('Losing 1 vote drops below the target');
  });

  it('unreachable and blocking use the blocking words', () => {
    const { title, desc } = whipCopy(
      analysisWith({ status: 'unreachable' }, { direction: 'oppose' }),
    );
    expect(title).toBe('The target of 2 can’t be reached');
    expect(desc).toContain('counted to block');
  });

  it('adds the quorum problem when there is no quorum', () => {
    const { desc } = whipCopy(
      analysisWith({}, { outcome: 'no_quorum', quorum: { required: 3, present: 2, met: false } }),
    );
    expect(desc).toContain('There is no quorum (2 of 3 present)');
  });
});

describe('structuralNote', () => {
  it('is empty unless non-voting members count toward the goal', () => {
    expect(structuralNote(analysisWith())).toBeNull();
    expect(structuralNote(analysisWith({ structural: 2 }, { direction: 'oppose' }))).toBe(
      '2 members not voting count toward the block: they can’t vote yes.',
    );
  });
});
