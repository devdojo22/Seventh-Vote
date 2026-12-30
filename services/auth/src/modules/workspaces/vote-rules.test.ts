import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionVoteRule } from '../../shared/types/api.types.js';
import { mergeVoteRules, toVoteRulesUpdate, voteRulesOf, voteRulesProblems, type VoteColumns } from './vote-rules.js';
import { updateSettingsSchema, voteRulesSchema } from './workspace.validation.js';

const CENSURE = {
  id: 'censure',
  label: 'Censure of a member',
  threshold: { type: 'count', needed: 9 },
  note: 'Rule 49 · confirmed',
  verified: true,
} satisfies ActionVoteRule;
const CONSENT = {
  id: 'consent',
  label: 'Consent-routed item',
  threshold: { type: 'consent' },
  note: 'Rule 45',
  verified: true,
} satisfies ActionVoteRule;

function workspace(overrides: Partial<VoteColumns> = {}): VoteColumns {
  return {
    voteBodySize: 13,
    voteMajorityThreshold: 7,
    voteQuorum: 7,
    voteActions: [CENSURE, CONSENT],
    voteRecusal: 'present',
    voteTieBreak: 'chair',
    ...overrides,
  };
}

const THREE_NUMBERS = { bodySize: 13, majorityThreshold: 7, quorum: 7 };

void test('voteRulesOf returns the full rules', () => {
  assert.deepEqual(voteRulesOf(workspace()), {
    ...THREE_NUMBERS,
    actions: [CENSURE, CONSENT],
    recusal: 'present',
    tieBreak: 'chair',
  });
});

void test('voteRulesOf is null until the three numbers are set', () => {
  assert.equal(voteRulesOf(workspace({ voteBodySize: null })), null);
  assert.equal(voteRulesOf(workspace({ voteMajorityThreshold: null })), null);
  assert.equal(voteRulesOf(workspace({ voteQuorum: null })), null);
});

void test('a workspace with the column defaults has ordinary passage only', () => {
  const rules = voteRulesOf(workspace({ voteActions: [], voteRecusal: 'excluded', voteTieBreak: 'fails' }));
  assert.ok(rules);
  assert.deepEqual(rules.actions, []);
  assert.equal(rules.recusal, 'excluded');
  assert.equal(rules.tieBreak, 'fails');
});

void test('stored data that bypassed validation is read leniently: bad actions dropped, unknown values defaulted', () => {
  const rules = voteRulesOf(
    workspace({ voteActions: [{ id: 'censure' }, CONSENT], voteRecusal: 'sometimes', voteTieBreak: 'coin' }),
  );
  assert.ok(rules);
  assert.deepEqual(rules.actions, [CONSENT]);
  assert.equal(rules.recusal, 'excluded');
  assert.equal(rules.tieBreak, 'fails');
  assert.deepEqual(voteRulesOf(workspace({ voteActions: { not: 'an array' } }))?.actions, []);
});

void test('the old three-number body is still accepted', () => {
  assert.equal(voteRulesSchema.safeParse(THREE_NUMBERS).success, true);
});

void test('every threshold type is accepted, with note and verified defaulted', () => {
  const actions = [
    { id: 'censure', label: 'Censure', threshold: { type: 'count', needed: 9 } },
    {
      id: 'veto_override',
      label: 'Veto override',
      threshold: { type: 'fraction', numerator: 2, denominator: 3, of: 'seats' },
    },
    { id: 'defer_drop', label: 'Defer', threshold: { type: 'present_majority' } },
    { id: 'consent', label: 'Consent', threshold: { type: 'consent' } },
  ];
  const parsed = voteRulesSchema.safeParse({ ...THREE_NUMBERS, actions, recusal: 'excluded', tieBreak: 'passes' });
  assert.ok(parsed.success);
  assert.deepEqual(parsed.data.actions?.[0], { ...actions[0], note: '', verified: true });
});

void test('bad action rules are rejected', () => {
  const bad = [
    { id: 'ordinary', label: 'Ordinary', threshold: { type: 'consent' } },
    { id: 'Censure!', label: 'Censure', threshold: { type: 'consent' } },
    { id: 'censure', label: '', threshold: { type: 'consent' } },
    { id: 'censure', label: 'Censure', threshold: { type: 'count', needed: 0 } },
    { id: 'censure', label: 'Censure', threshold: { type: 'fraction', numerator: 4, denominator: 3, of: 'seats' } },
    { id: 'censure', label: 'Censure', threshold: { type: 'fraction', numerator: 2, denominator: 3, of: 'everyone' } },
    { id: 'censure', label: 'Censure', threshold: { type: 'unanimous' } },
    { id: 'censure', label: 'Censure', threshold: { type: 'consent' }, extra: true },
  ];
  for (const action of bad) {
    assert.equal(
      voteRulesSchema.safeParse({ ...THREE_NUMBERS, actions: [action] }).success,
      false,
      JSON.stringify(action),
    );
  }
});

void test('duplicate ids and unknown recusal or tie-break values are rejected', () => {
  const dup = { id: 'consent', label: 'Consent', threshold: { type: 'consent' } };
  assert.equal(voteRulesSchema.safeParse({ ...THREE_NUMBERS, actions: [dup, dup] }).success, false);
  assert.equal(voteRulesSchema.safeParse({ ...THREE_NUMBERS, recusal: 'absent' }).success, false);
  assert.equal(voteRulesSchema.safeParse({ ...THREE_NUMBERS, tieBreak: 'coin' }).success, false);
});

void test('the three-number checks still apply, and unknown fields are rejected', () => {
  assert.equal(voteRulesSchema.safeParse({ ...THREE_NUMBERS, majorityThreshold: 14 }).success, false);
  assert.equal(voteRulesSchema.safeParse({ ...THREE_NUMBERS, quorum: 14 }).success, false);
  const expectedUpdatedAt = '2026-12-31T10:00:00.000Z';
  assert.equal(updateSettingsSchema.safeParse({ voteRules: THREE_NUMBERS, expectedUpdatedAt }).success, true);
  assert.equal(updateSettingsSchema.safeParse({ voteRules: THREE_NUMBERS, expectedUpdatedAt, other: 1 }).success, false);
  assert.equal(updateSettingsSchema.safeParse({ voteRules: THREE_NUMBERS }).success, false);
});

void test('fields left out keep their saved values', () => {
  const merged = mergeVoteRules({ ...THREE_NUMBERS, bodySize: 12 }, workspace());
  assert.deepEqual(merged.actions, [CENSURE, CONSENT]);
  assert.equal(merged.recusal, 'present');
  assert.equal(merged.tieBreak, 'chair');
  assert.equal(merged.bodySize, 12);
});

void test('fields sent replace the saved ones; an empty list clears the actions', () => {
  const merged = mergeVoteRules({ ...THREE_NUMBERS, actions: [], recusal: 'excluded', tieBreak: 'fails' }, workspace());
  assert.deepEqual(merged.actions, []);
  assert.equal(merged.recusal, 'excluded');
  assert.equal(merged.tieBreak, 'fails');
});

void test('an action cannot need more seats than the body has, including after lowering the body size', () => {
  assert.deepEqual(voteRulesProblems(mergeVoteRules(THREE_NUMBERS, workspace())), []);
  const shrunk = mergeVoteRules({ bodySize: 8, majorityThreshold: 5, quorum: 5 }, workspace());
  assert.deepEqual(voteRulesProblems(shrunk), ['Censure of a member needs 9 votes but the body has only 8 seats']);
});

void test('toVoteRulesUpdate writes all six columns', () => {
  const rules = mergeVoteRules({ ...THREE_NUMBERS, tieBreak: 'passes' }, workspace());
  const update = toVoteRulesUpdate(rules);
  assert.deepEqual(update, {
    voteBodySize: 13,
    voteMajorityThreshold: 7,
    voteQuorum: 7,
    voteActions: [CENSURE, CONSENT],
    voteRecusal: 'present',
    voteTieBreak: 'passes',
  });
});
