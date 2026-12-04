import { describe, expect, it } from 'vitest';
import type { VoteRules } from './access-api';
import {
  describeThreshold,
  idFromLabel,
  newActionRow,
  toFormValues,
  toVoteRules,
  voteRulesFormSchema,
  type VoteRulesFormValues,
} from './vote-rules-form';

const MEMPHIS: VoteRules = {
  bodySize: 13,
  majorityThreshold: 7,
  quorum: 7,
  recusal: 'excluded',
  tieBreak: 'fails',
  actions: [
    {
      id: 'censure',
      label: 'Censure of a member',
      threshold: { type: 'count', needed: 9 },
      note: 'Rule 49',
      verified: true,
    },
    {
      id: 'veto_override',
      label: 'Veto override',
      threshold: { type: 'fraction', numerator: 2, denominator: 3, of: 'seats' },
      note: '',
      verified: false,
    },
    {
      id: 'defer_drop',
      label: 'Defer or drop item',
      threshold: { type: 'present_majority' },
      note: 'Rule 41',
      verified: true,
    },
    {
      id: 'consent',
      label: 'Consent-routed item',
      threshold: { type: 'consent' },
      note: 'Rule 45',
      verified: true,
    },
  ],
};

const valid = (values: VoteRulesFormValues) => voteRulesFormSchema.safeParse(values).success;
const errorPaths = (values: VoteRulesFormValues) => {
  const result = voteRulesFormSchema.safeParse(values);
  return result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
};

describe('vote rules form', () => {
  it('round-trips saved rules unchanged, ids included', () => {
    const values = toFormValues(MEMPHIS);
    expect(valid(values)).toBe(true);
    expect(toVoteRules(values)).toEqual(MEMPHIS);
  });

  it('can take the procedure separately from the three numbers', () => {
    const values = toFormValues(null, MEMPHIS);
    expect(Number.isNaN(values.bodySize)).toBe(true);
    expect(values.actions.map((row) => row.id)).toEqual(MEMPHIS.actions.map((a) => a.id));
  });

  it('gives a new row an id from its label, unique among the others', () => {
    const values = toFormValues(MEMPHIS);
    values.actions.push({ ...newActionRow(), label: 'Censure of a member!', needed: 9 });
    values.actions.push({ ...newActionRow(), label: '  Charter amendment ', type: 'consent' });
    const rules = toVoteRules(values);
    expect(rules.actions.map((a) => a.id)).toEqual([
      'censure',
      'veto_override',
      'defer_drop',
      'consent',
      'censure_of_a_member',
      'charter_amendment',
    ]);
    expect(rules.actions[5]?.label).toBe('Charter amendment');
  });

  it('makes valid ids from awkward labels, at most 40 characters', () => {
    expect(idFromLabel('2/3 override', new Set())).toBe('action_2_3_override');
    expect(idFromLabel('X', new Set())).toBe('x_rule');
    expect(idFromLabel('Ordinary', new Set())).toBe('ordinary_rule');
    expect(idFromLabel('Consent', new Set(['consent', 'consent_2']))).toBe('consent_3');
    const long = 'a very long action type name that keeps going and going';
    const first = idFromLabel(long, new Set());
    expect(first.length).toBeLessThanOrEqual(40);
    const second = idFromLabel(long, new Set([first]));
    expect(second.length).toBeLessThanOrEqual(40);
    expect(second).not.toBe(first);
    expect(second).toMatch(/^[a-z][a-z0-9_]{1,39}$/);
  });

  it('checks only the fields the chosen rule type uses', () => {
    const values = toFormValues(MEMPHIS);
    values.actions.push({ ...newActionRow(), label: 'Appeal', type: 'present_majority' }); // needed is NaN
    expect(valid(values)).toBe(true);
  });

  it('rejects a count above the body size, a bad fraction, and duplicate or ordinary names', () => {
    const values = toFormValues(MEMPHIS);
    values.actions.push({ ...newActionRow(), label: 'Too many', needed: 14 });
    values.actions.push({
      ...newActionRow(),
      label: 'Bad fraction',
      type: 'fraction',
      numerator: 4,
      denominator: 3,
    });
    values.actions.push({ ...newActionRow(), label: 'veto override', type: 'consent' });
    values.actions.push({ ...newActionRow(), label: 'Ordinary', type: 'consent' });
    values.actions.push({ ...newActionRow(), label: 'Empty count' });
    expect(errorPaths(values)).toEqual([
      'actions.4.needed',
      'actions.5.numerator',
      'actions.6.label',
      'actions.7.label',
      'actions.8.needed',
    ]);
  });

  it('keeps the three-number checks', () => {
    expect(errorPaths({ ...toFormValues(MEMPHIS), majorityThreshold: 14, quorum: 14 })).toEqual([
      'majorityThreshold',
      'quorum',
    ]);
  });

  it('starts an unconfigured workspace with ordinary passage only', () => {
    const values = toFormValues(null);
    expect(values.actions).toEqual([]);
    expect(values.recusal).toBe('excluded');
    expect(values.tieBreak).toBe('fails');
  });

  it('describes each rule type in plain words', () => {
    expect(MEMPHIS.actions.map((a) => describeThreshold(a.threshold, 13))).toEqual([
      '9 of 13 seats',
      '2/3 of all seats',
      'Majority of members present',
      'Consent: one objection removes it',
    ]);
  });
});
