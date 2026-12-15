// Abstain, identify-only: the UI names members predicted to abstain and shows how they are counted, while
// the vote math stays the server's (services/api/simulation/tests/test_abstain.py).
import { describe, expect, it } from 'vitest';
import { testCouncilConfig } from '@/test/council-fixtures';
import { YOUR_CALL_STANCES } from '@/data/stances';
import { abstainNote } from '@/features/prep/prep-brief';
import type { ServerSessionAnalysis, SessionRun } from '@/features/simulation/simulation-api';
import { makeAnswer } from '@/test/factories';
import {
  ORDINARY,
  SESSION_INPUT,
  dana,
  eli,
  members,
  serverAnalysis,
  sessionRun,
} from '@/test/session-fixtures';
import { buildSessionReport } from './report/session-report';
import { abstentionNotice, resultNotices } from './results/result-notices';
import { toSessionAnalysis } from './session-analysis';
import { PREDICTED_VOTE_LABELS } from './session-comparison';
import { whipCopy, whipFootnote, whipGroups } from './whip-summary';

/** The fixture session with Eli predicted to abstain instead of undecided. */
function abstainingAnalysis(abstainers = [eli.uuid], rule = 'present'): ServerSessionAnalysis {
  const base = serverAnalysis();
  return serverAnalysis({
    whip: {
      ...base.whip,
      groups: { ...base.whip.groups, undecided: [], abstaining: abstainers },
    },
    tally: { ...base.tally, Undecided: 0, Abstain: abstainers.length },
    abstentions: { members: abstainers, rule },
  });
}

function abstainingRun(analysis = abstainingAnalysis()): SessionRun {
  return {
    ...sessionRun(analysis),
    answers: [makeAnswer(dana, 'Lean Support'), makeAnswer(eli, 'Abstain')],
  };
}

const resolved = (run: SessionRun) => toSessionAnalysis(run, members, [ORDINARY]);

describe('a session with a member predicted to abstain', () => {
  it('resolves the abstaining member with their stance', () => {
    const a = resolved(abstainingRun());
    expect(a.voting.map((r) => [r.member.id, r.stance])).toEqual([
      ['dana', 'Lean Support'],
      ['eli', 'Abstain'],
    ]);
    expect(a.abstentions.members.map((r) => r.member.id)).toEqual(['eli']);
    expect(a.abstentions.rule).toBe('present');
  });

  it('gives abstentions their own tally segment, only when someone abstains', () => {
    const counts = (run: SessionRun) =>
      Object.fromEntries(resolved(run).tally.map((s) => [s.key, s.count]));
    expect(counts(abstainingRun())).toMatchObject({ Undecided: 0, Abstain: 1 });
    expect(Object.keys(counts(abstainingRun()))).toEqual([
      'Strong Oppose',
      'Lean Oppose',
      'Undecided',
      'Abstain',
      'Lean Support',
      'Strong Support',
      'not-voting',
    ]);
    expect(Object.keys(counts(sessionRun()))).not.toContain('Abstain');
  });

  it('shows an Abstaining whip group after Undecided, only when someone abstains', () => {
    const groups = whipGroups(resolved(abstainingRun()));
    expect(groups.map((g) => g.label)).toEqual([
      'Firm yes',
      'Leaning yes',
      'Undecided',
      'Abstaining',
      'Leaning no',
      'Firm no',
      'Not voting',
    ]);
    const abstaining = groups.find((g) => g.key === 'abstaining');
    expect(abstaining?.rows.map((r) => r.member.id)).toEqual(['eli']);
    expect(abstaining?.stance).toBe('Abstain');
    expect(abstaining?.countsTowardGoal).toBe(false);
    expect(whipGroups(resolved(sessionRun())).map((g) => g.key)).not.toContain('abstaining');
  });

  it('keeps the Abstaining label when the goal is to block', () => {
    const base = abstainingAnalysis();
    const groups = whipGroups(resolved(abstainingRun({ ...base, direction: 'oppose' })));
    expect(groups.find((g) => g.key === 'abstaining')?.label).toBe('Abstaining');
  });

  it('says in the whip footnote that, when passing, abstaining members count like undecided ones', () => {
    expect(whipFootnote(resolved(abstainingRun()))).toContain(
      'Abstaining members are counted like undecided ones (present, not voting yes) and are in the flip path with them.',
    );
  });
});

describe('abstention notice', () => {
  it('names one member and says how they are counted, without asking for attention', () => {
    const notice = abstentionNotice(resolved(abstainingRun()));
    expect(notice).toEqual({
      kind: 'abstentions',
      title: 'One member predicted to abstain',
      body: 'Member eli is expected to be present but vote neither yes nor no. An abstention counts as present and not a yes vote, so it doesn’t help pass the item.',
      attention: false,
    });
  });

  it('names several members', () => {
    const run = {
      ...abstainingRun(abstainingAnalysis([dana.uuid, eli.uuid])),
      answers: [makeAnswer(dana, 'Abstain'), makeAnswer(eli, 'Abstain')],
    };
    const notice = abstentionNotice(resolved(run));
    expect(notice?.title).toBe('2 members predicted to abstain');
    expect(notice?.body).toMatch(/^Member dana and Member eli are expected to be present/);
    expect(notice?.body).toContain('so it doesn’t help pass the item');
  });

  it('is left out when nobody abstains', () => {
    expect(abstentionNotice(resolved(sessionRun()))).toBeNull();
    expect(resultNotices(resolved(sessionRun()), null).map((n) => n.kind)).not.toContain(
      'abstentions',
    );
  });

  it('sits after the evidence notice and before the threshold note', () => {
    const kinds = resultNotices(resolved(abstainingRun()), null).map((n) => n.kind);
    expect(kinds).toEqual(['abstentions', 'threshold']);
  });
});

describe('when blocking (option A: an abstention counts toward the block)', () => {
  /** Eli abstains on an ask to block; the server counted him toward the block (likely, not secured). */
  function blockingRun(rule = 'present', basis: 'present' | 'consent' = 'present'): SessionRun {
    const base = abstainingAnalysis([eli.uuid], rule);
    const analysis: ServerSessionAnalysis = {
      ...base,
      direction: 'oppose',
      threshold: { ...base.threshold, basis, label: '2 of 2 present', denominator: 2 },
      whip: {
        ...base.whip,
        secured: 0,
        likely: 2,
        needed: 0,
        cushion: 0,
        status: basis === 'consent' ? 'consent' : 'likely',
        flipPath: [],
      },
    };
    return {
      ...sessionRun(analysis),
      answers: [makeAnswer(dana, 'Lean Oppose'), makeAnswer(eli, 'Abstain')],
    };
  }
  const abstaining = (run: SessionRun) =>
    whipGroups(resolved(run)).find((g) => g.key === 'abstaining');

  it('says in the notice that the abstention counts toward the block', () => {
    expect(abstentionNotice(resolved(blockingRun()))?.body).toBe(
      'Member eli is expected to be present but vote neither yes nor no. An abstention counts as present and not a yes vote, so it counts toward the block, as a no would.',
    );
  });

  it('marks the Abstaining whip group as counting toward the block, on screen and in the PDF', () => {
    expect(abstaining(blockingRun())?.countsTowardGoal).toBe(true);
    const report = buildSessionReport(
      resolved(blockingRun()),
      SESSION_INPUT,
      testCouncilConfig(3),
      new Date(0),
    );
    expect(report.whip?.groups.find((g) => g.key === 'abstaining')?.countsTowardGoal).toBe(true);
  });

  it('names the abstaining members in the likely count and the footnote', () => {
    expect(whipCopy(resolved(blockingRun())).desc).toContain('0 firm, 1 leaning and 1 abstaining');
    expect(whipFootnote(resolved(blockingRun()))).toContain(
      'Abstaining members count toward the block as likely, not secured, votes, so they are not in the flip path.',
    );
  });

  it('does not count an abstention as an objection on a consent item', () => {
    const run = blockingRun('present', 'consent');
    expect(abstaining(run)?.countsTowardGoal).toBe(false);
    expect(abstentionNotice(resolved(run))?.body).toContain(
      'An abstention is not an objection, so it doesn’t take the item off consent.',
    );
  });

  it('shows a session saved before the rule as counted like undecided, also when blocking', () => {
    const run = blockingRun('pending');
    expect(abstaining(run)?.countsTowardGoal).toBe(false);
    expect(abstentionNotice(resolved(run))?.body).toContain(
      'This session was counted before the abstention rule was set',
    );
    expect(whipFootnote(resolved(run))).toContain(
      'This session counted abstaining members like undecided ones',
    );
    expect(whipCopy(resolved(run)).desc).not.toContain('abstaining');
  });
});

describe('session report', () => {
  const report = (run: SessionRun) =>
    buildSessionReport(resolved(run), SESSION_INPUT, testCouncilConfig(3), new Date(0));

  it('carries the abstention notice, tally segment and whip group', () => {
    const r = report(abstainingRun());
    expect(r.notices.find((n) => n.kind === 'abstentions')?.title).toBe(
      'One member predicted to abstain',
    );
    expect(r.tally.find((s) => s.key === 'Abstain')?.count).toBe(1);
    expect(r.whip?.groups.find((g) => g.key === 'abstaining')?.names).toEqual(['Member eli']);
  });

  it('has none of them when nobody abstains', () => {
    const r = report(sessionRun());
    expect(r.notices.map((n) => n.kind)).not.toContain('abstentions');
    expect(r.tally.map((s) => s.key)).not.toContain('Abstain');
    expect(r.whip?.groups.map((g) => g.key)).not.toContain('abstaining');
  });
});

describe('around the session', () => {
  it('labels a predicted abstention in the comparison', () => {
    expect(PREDICTED_VOTE_LABELS.abstain).toBe('Abstain');
  });

  it('explains Abstain under a prep brief, and nothing for other stances', () => {
    expect(abstainNote('Abstain')).toMatch(/^Predicted to abstain: present, but voting neither/);
    expect(abstainNote('Undecided')).toBeNull();
    expect(abstainNote('Lean Support')).toBeNull();
  });

  it('keeps Abstain out of the five-point Your call scale', () => {
    expect(YOUR_CALL_STANCES).toEqual([
      'Strong Support',
      'Lean Support',
      'Undecided',
      'Lean Oppose',
      'Strong Oppose',
    ]);
  });
});
