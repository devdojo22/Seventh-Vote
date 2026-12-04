// M5/04: 1-on-1 Prep carries the session's item details and shows the member's place in its vote.
import { describe, expect, it } from 'vitest';
import { toSessionAnalysis } from '@/features/session/session-analysis';
import { ORDINARY, SESSION_INPUT, members, sessionRun } from '@/test/session-fixtures';
import {
  memberPlace,
  placeFacts,
  placeNote,
  prepAgenda,
  prepPlace,
  type PrepSession,
  type PrepValues,
} from './prep-brief';

const analysis = toSessionAnalysis(sessionRun(), members, [ORDINARY]);
const SESSION: PrepSession = { input: SESSION_INPUT, rule: ORDINARY, analysis };

const sessionValues = (memberId: string): PrepValues => ({
  memberId,
  category: SESSION_INPUT.category,
  ask: SESSION_INPUT.ask,
  pitch: SESSION_INPUT.desc,
});

describe('prepAgenda', () => {
  it('sends the session item details when the pitch is the session item', () => {
    const agenda = prepAgenda(sessionValues('eli'), SESSION);
    expect(agenda.title).toBe(SESSION_INPUT.title);
    expect(agenda.context).toMatchObject({
      actionType: ORDINARY.label,
      fiscalImpact: 'neutral',
      mayorPriority: false,
      districtImpact: 'citywide',
      committee: 'Public Works',
    });
  });

  it('sends no session details once the pitch is edited, or without a session', () => {
    const edited = { ...sessionValues('eli'), pitch: 'A different idea' };
    expect(prepAgenda(edited, SESSION).context).toBeUndefined();
    expect(prepAgenda(edited, SESSION).title).toBe('A different idea');
    expect(prepAgenda(sessionValues('eli'), null).context).toBeUndefined();
  });
});

describe('prepPlace', () => {
  it('places the member in the session vote', () => {
    expect(prepPlace(sessionValues('eli'), SESSION)).toEqual({
      sessionTitle: SESSION_INPUT.title,
      participation: 'present',
      sessionStance: 'Undecided',
      whipGroup: 'Undecided',
      whipTitle: '1 vote short of 2',
      likely: 1,
      target: 2,
      movability: 90,
      pivotal: { priority: 90, mode: 'reach' },
      flipPath: { rank: 1, of: 1 },
      outreachRank: 1,
    });
  });

  it('is empty when the ask changed, the pitch changed, or the session has not run', () => {
    expect(prepPlace({ ...sessionValues('eli'), ask: 'Oppose' }, SESSION)).toBeNull();
    expect(prepPlace({ ...sessionValues('eli'), pitch: 'Other' }, SESSION)).toBeNull();
    expect(prepPlace(sessionValues('eli'), { ...SESSION, analysis: null })).toBeNull();
  });

  it('is empty for a member outside the session', () => {
    expect(memberPlace(analysis, 'nobody', 'Item')).toBeNull();
  });
});

describe('placeFacts and placeNote', () => {
  it('lists the vote facts for a present member', () => {
    const place = memberPlace(analysis, 'dana', 'Item');
    expect(place && placeFacts(place)).toEqual([
      { label: 'Whip group', value: 'Leaning yes' },
      { label: 'Session read', value: 'Lean Support' },
      { label: 'Movability', value: '65 / 100' },
      { label: 'Pivotal', value: 'No single-member swing' },
      { label: 'Flip path', value: 'Not on the flip path' },
      { label: 'Outreach', value: 'Not in the first three' },
    ]);
  });

  it('says a not-voting member is not counted', () => {
    const place = memberPlace(analysis, 'fay', 'Item');
    expect(place && placeFacts(place)).toEqual([
      { label: 'Whip group', value: 'Not voting (recused)' },
      { label: 'Session read', value: 'Not simulated' },
    ]);
    expect(place && placeNote(place, 'Undecided')).toContain('was recused');
  });

  it('flags a fresh read that differs from the session read', () => {
    const place = memberPlace(analysis, 'eli', 'Item');
    expect(place && placeNote(place, 'Undecided')).toBeNull();
    expect(place && placeNote(place, 'Lean Support')).toContain(
      'In the session this member read as Undecided; this fresh read is Lean Support',
    );
  });
});
