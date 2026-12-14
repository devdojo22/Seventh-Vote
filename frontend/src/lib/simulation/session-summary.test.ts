// M5 D3: the note on the "First three conversations" list says why it is empty when the item can't be met.
import { describe, expect, it } from 'vitest';
import { toSessionAnalysis } from '@/features/session/session-analysis';
import type { ServerSessionAnalysis } from '@/features/simulation/simulation-api';
import { ORDINARY, members, serverAnalysis, sessionRun } from '@/test/session-fixtures';
import { outreachNote } from './session-summary';

function analysisWith(overrides: Partial<ServerSessionAnalysis>) {
  return toSessionAnalysis(sessionRun(serverAnalysis(overrides)), members, [ORDINARY]);
}

describe('outreachNote', () => {
  it('says no conversation can change a result that can’t be met', () => {
    const analysis = analysisWith({
      outcome: 'unreachable',
      outreach: [],
      pivotal: { mode: 'none', candidates: [] },
    });
    expect(analysis.lobby).toEqual([]);
    expect(outreachNote(analysis)).toBe('No conversation can change this result');
  });

  it('says so too when quorum also fails and the outcome is no_quorum', () => {
    const base = serverAnalysis();
    const analysis = analysisWith({
      outcome: 'no_quorum',
      quorum: { required: 7, present: 6, met: false },
      outreach: [],
      pivotal: { mode: 'none', candidates: [] },
      whip: { ...base.whip, status: 'unreachable' },
    });
    expect(outreachNote(analysis)).toBe('No conversation can change this result');
  });

  it('keeps the usual notes otherwise', () => {
    expect(outreachNote(analysisWith({ outcome: 'consent' }))).toBe('Highest objection risk');
    expect(
      outreachNote(analysisWith({ outcome: 'short', pivotal: { mode: 'none', candidates: [] } })),
    ).toBe('Movability; no single-member pivot');
  });
});
