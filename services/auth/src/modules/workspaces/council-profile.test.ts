import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import type { CouncilProfile } from '../../shared/types/api.types.js';
import { councilProfileAuditMeta, councilProfileOf, toCouncilProfileColumn } from './council-profile.js';
import { councilProfileSchema, SOURCE_CAVEATS_MAX, updateCouncilProfileSchema } from './workspace.validation.js';

const PROFILE = {
  termLabel: '2024–27',
  snapshotLabel: 'Research snapshot · Dec 3, 2026',
  snapshotNote: 'Runs against the Dec 3 public-record snapshot.',
  rulesOfProcedure: {
    name: 'Council Rules of Procedure',
    url: 'https://example.gov/rules.pdf',
    label: 'Council Rules (through Sep. 9, 2025)',
  },
  procedure: {
    oneShotStakes: { title: 'One-shot stakes · Rule 39b', body: 'It cannot return for six months.' },
    committeeReferralHint: 'Rules 38a and 39c require committee referral.',
    committeeChairHint: 'The chair’s name appears after committee action.',
    attendanceNote: 'Absent and recused members are excluded from “majority present” math.',
    consentNote: 'Rule 45 allows any one member to pull an item from consent.',
  },
  research: { sourceCaveats: ['Recaps are flagged for verification.'], knownLimitations: 'Thin records.' },
} satisfies CouncilProfile;

const EMPTY = {
  termLabel: '',
  snapshotLabel: '',
  snapshotNote: '',
  rulesOfProcedure: null,
  procedure: {
    oneShotStakes: null,
    committeeReferralHint: '',
    committeeChairHint: '',
    attendanceNote: '',
    consentNote: '',
  },
  research: { sourceCaveats: [], knownLimitations: '' },
} satisfies CouncilProfile;

void test('a full profile and an all-empty profile are both valid', () => {
  assert.deepEqual(councilProfileSchema.parse(PROFILE), PROFILE);
  assert.deepEqual(councilProfileSchema.parse(EMPTY), EMPTY);
});

void test('text is trimmed', () => {
  const parsed = councilProfileSchema.parse({ ...PROFILE, termLabel: '  2024–27  ' });
  assert.equal(parsed.termLabel, '2024–27');
});

void test('the Rules of Procedure link must be https', () => {
  for (const url of ['http://example.gov/rules.pdf', 'javascript:alert(1)', 'not a link']) {
    const result = councilProfileSchema.safeParse({
      ...PROFILE,
      rulesOfProcedure: { ...PROFILE.rulesOfProcedure, url },
    });
    assert.equal(result.success, false, url);
  }
});

void test('refuses unknown fields, missing sections, control characters and too much text', () => {
  const invalid: unknown[] = [
    { ...PROFILE, extra: 'x' },
    { ...PROFILE, procedure: { ...PROFILE.procedure, extra: 'x' } },
    { termLabel: '2024–27' },
    { ...PROFILE, snapshotNote: 'line one\nline two' },
    { ...PROFILE, termLabel: 'x'.repeat(41) },
    { ...PROFILE, research: { ...PROFILE.research, knownLimitations: 'x'.repeat(1001) } },
    { ...PROFILE, research: { ...PROFILE.research, sourceCaveats: [''] } },
    {
      ...PROFILE,
      research: { ...PROFILE.research, sourceCaveats: Array.from({ length: SOURCE_CAVEATS_MAX + 1 }, () => 'c') },
    },
    { ...PROFILE, procedure: { ...PROFILE.procedure, oneShotStakes: { title: '', body: 'x' } } },
    { ...PROFILE, rulesOfProcedure: { ...PROFILE.rulesOfProcedure, name: '' } },
  ];
  for (const value of invalid) assert.equal(councilProfileSchema.safeParse(value).success, false);
});

void test('the update body takes a profile or null and the time it is based on, and nothing else', () => {
  const expectedUpdatedAt = '2026-12-31T10:00:00.000Z';
  const accepts = (body: object) => updateCouncilProfileSchema.safeParse(body).success;
  assert.equal(accepts({ councilProfile: PROFILE, expectedUpdatedAt }), true);
  assert.equal(accepts({ councilProfile: null, expectedUpdatedAt }), true);
  assert.equal(accepts({ expectedUpdatedAt }), false);
  assert.equal(accepts({ councilProfile: PROFILE }), false);
  assert.equal(accepts({ councilProfile: PROFILE, expectedUpdatedAt, voteRules: {} }), false);
});

void test('a stored profile is read back; an unreadable one counts as not set', () => {
  assert.deepEqual(councilProfileOf({ councilProfile: PROFILE }), PROFILE);
  assert.equal(councilProfileOf({ councilProfile: null }), null);
  assert.equal(councilProfileOf({ councilProfile: { termLabel: 1 } }), null);
  assert.equal(councilProfileOf({ councilProfile: [] }), null);
});

void test('the stored column holds the profile, or a database NULL when cleared', () => {
  assert.deepEqual(toCouncilProfileColumn(PROFILE), PROFILE);
  assert.equal(toCouncilProfileColumn(null), Prisma.DbNull);
  const withExtra = { ...PROFILE, extra: 'not stored' };
  assert.deepEqual(toCouncilProfileColumn(withExtra), PROFILE);
});

void test('the audit entry names the changed sections, never their text', () => {
  const edited = { ...PROFILE, termLabel: '2028–31', research: { ...PROFILE.research, knownLimitations: 'New.' } };
  assert.deepEqual(councilProfileAuditMeta(PROFILE, edited), { cleared: false, changed: 'termLabel,research' });
  assert.deepEqual(councilProfileAuditMeta(PROFILE, PROFILE), { cleared: false, changed: '' });
  assert.deepEqual(councilProfileAuditMeta(null, PROFILE), {
    cleared: false,
    changed: 'termLabel,snapshotLabel,snapshotNote,rulesOfProcedure,procedure,research',
  });
  assert.deepEqual(councilProfileAuditMeta(PROFILE, null), {
    cleared: true,
    changed: 'termLabel,snapshotLabel,snapshotNote,rulesOfProcedure,procedure,research',
  });
  assert.deepEqual(councilProfileAuditMeta(null, null), { cleared: true, changed: '' });
  const meta = JSON.stringify(councilProfileAuditMeta(null, PROFILE));
  assert.ok(!meta.includes(PROFILE.research.knownLimitations));
});
