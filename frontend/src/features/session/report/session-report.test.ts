// M5/03: the PDF report's whip section, built from the same server analysis as the whip panel.
import { describe, expect, it } from 'vitest';
import { councilConfig } from '@/data/council';
import type { ServerSessionAnalysis } from '@/features/simulation/simulation-api';
import {
  ORDINARY,
  SESSION_INPUT as INPUT,
  members,
  serverAnalysis,
  sessionRun,
} from '@/test/session-fixtures';
import { toSessionAnalysis } from '../session-analysis';
import { buildSessionReport } from './session-report';

function report(overrides: Partial<ServerSessionAnalysis> = {}) {
  const analysis = toSessionAnalysis(sessionRun(serverAnalysis(overrides)), members, [ORDINARY]);
  return buildSessionReport(analysis, INPUT, { ...councilConfig, seatCount: 3 }, new Date(0));
}

describe('buildSessionReport whip section', () => {
  it('carries the whip count, groups and flip path', () => {
    const whip = report().whip;
    expect(whip).not.toBeNull();
    expect(whip?.title).toBe('1 vote short of 2');
    expect(whip?.tone).toBe('negative');
    expect([whip?.likely, whip?.target]).toEqual([1, 2]);
    expect(whip?.groups.find((g) => g.key === 'leaning')?.names).toEqual(['Member dana']);
    expect(whip?.groups.find((g) => g.key === 'notVoting')?.names).toEqual([
      'Member fay (recused)',
    ]);
    expect(whip?.flipPath?.needed).toBe(1);
    expect(whip?.flipPath?.members.map((m) => [m.name, m.priority])).toEqual([['Member eli', 90]]);
  });

  it('leaves out the flip path once the target is reached', () => {
    const base = serverAnalysis();
    const whip = report({
      whip: { ...base.whip, status: 'likely', likely: 2, needed: 0, flipPath: [] },
    }).whip;
    expect(whip?.tone).toBe('positive');
    expect(whip?.flipPath).toBeNull();
  });

  it('has no whip section for a consent item', () => {
    const base = serverAnalysis();
    expect(
      report({ outcome: 'consent', whip: { ...base.whip, status: 'consent', flipPath: [] } }).whip,
    ).toBeNull();
  });
});
