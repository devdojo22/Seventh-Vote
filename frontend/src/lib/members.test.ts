import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeMember } from '@/test/factories';
import { memberSchema } from '@/types/member';
import { initials, primaryRole, recordDepth } from './members';

describe('initials', () => {
  it('skips a title before the name, as the council roster writes it', () => {
    expect(initials('Dr. Jeff Warren')).toBe('JW');
    expect(initials('Dr. Michalyn Easter-Thomas')).toBe('ME');
  });

  it('keeps names without a title as they were', () => {
    expect(initials('Jeff Warren')).toBe('JW');
    expect(initials('Edmund Ford, Sr.')).toBe('EF');
    expect(initials('JB Smiley, Jr.')).toBe('JB');
  });

  it('gives every current Memphis member the same initials as before', () => {
    expect(initials('J. Ford Canale')).toBe('JF');
    expect(initials('Pearl Eva Walker')).toBe('PE');
    expect(initials('Jana Swearengen-Washington')).toBe('JS');
  });

  it('handles extra spaces, a lone title and an empty name', () => {
    expect(initials('  Dr.   Jeff   Warren ')).toBe('JW');
    expect(initials('Dr.')).toBe('');
    expect(initials('')).toBe('');
  });

  it('skips the same titles and suffixes as the server, in any case and with a trailing comma', () => {
    expect(initials('Rev Jane Doe')).toBe('JD');
    expect(initials('DR. Jeff Warren')).toBe('JW');
    expect(initials('Hon Jane Doe')).toBe('JD');
    expect(initials('Rev., Jane Doe')).toBe('JD');
    expect(initials('Edmund Ford III')).toBe('EF');
  });
});

describe('primaryRole', () => {
  const withRoles = (leadership_role: string, committees: Record<string, string>) =>
    makeMember('a', {}, { leadership_role, committees });

  it('uses the leadership role when the member holds one', () => {
    expect(primaryRole(withRoles('Chairwoman', { Budget: 'Chair' }))).toBe('Chairwoman');
  });

  it('falls back to a committee the member currently chairs', () => {
    expect(primaryRole(withRoles('None', { Budget: 'Member', Housing: 'Chair (2026)' }))).toBe(
      'Chair (2026) · Housing',
    );
  });

  it('skips committee chairs the member no longer holds', () => {
    const member = withRoles('none (committee chair only)', {
      'Economic Development': 'Former Committee Chair (2024-2025)',
      Housing: 'Vice Chair',
    });
    expect(primaryRole(member)).toBe('Vice Chair · Housing');
  });

  it('says "Council member" when no current chair role is left', () => {
    expect(primaryRole(withRoles('None', { Budget: 'Past Chair', Parks: 'Chair-elect' }))).toBe(
      'Council member',
    );
  });
});

describe('recordDepth', () => {
  it('scores votes, issue positions (double) and sourced quotes', () => {
    // 6 + 5 * 2 + 2 = 18 of 20
    expect(recordDepth(makeMember('a', { votes: 6, positions: 5, sourcedQuotes: 2 }))).toEqual({
      label: 'Strong',
      percent: 90,
    });
  });

  it('does not count quotes without a source link', () => {
    const withUnsourced = makeMember('a', { votes: 4, sourcedQuotes: 1, unsourcedQuotes: 5 });
    expect(recordDepth(withUnsourced)).toEqual(
      recordDepth(makeMember('b', { votes: 4, sourcedQuotes: 1 })),
    );
  });

  it.each([
    [16, 'Strong'],
    [15, 'Moderate'],
    [11, 'Moderate'],
    [10, 'Thin'],
    [0, 'Thin'],
  ] as const)('a score of %i is %s', (votes, label) => {
    expect(recordDepth(makeMember('a', { votes })).label).toBe(label);
  });

  it('caps the percentage at 100', () => {
    expect(recordDepth(makeMember('a', { votes: 40 })).percent).toBe(100);
  });

  it('treats an empty dossier as Thin, 0%', () => {
    expect(recordDepth(makeMember('a'))).toEqual({ label: 'Thin', percent: 0 });
  });

  it('gives every member the same result for the same evidence, whoever they are', () => {
    const evidence = { votes: 4, positions: 3, sourcedQuotes: 1 };
    const results = ['janika-white', 'edmund-ford-sr', 'jerri-green', 'someone-else'].map((id) =>
      recordDepth(makeMember(id, evidence, { name: id, district: `D-${id}`, data_gaps: ['gap'] })),
    );
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
  });

  it('is unaffected by data gaps, workspace basis or version', () => {
    const base = recordDepth(makeMember('a', { votes: 5, positions: 2 }));
    expect(
      recordDepth(
        makeMember(
          'a',
          { votes: 5, positions: 2 },
          { data_gaps: ['x', 'y', 'z'], basis: 'unreviewed', version_no: 4 },
        ),
      ),
    ).toEqual(base);
  });

  it('scores the Memphis snapshot by evidence alone (no member-specific adjustment)', () => {
    const file = new URL(
      '../../../services/api/council/fixtures/memphis_snapshot.json',
      import.meta.url,
    );
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown[];
    const members = raw.map((m) =>
      memberSchema.parse({ ...(m as object), uuid: '', basis: 'approved', version_no: 1 }),
    );
    const depth = Object.fromEntries(members.map((m) => [m.id, recordDepth(m)]));

    // Formerly reduced by hard-coded IDs; now scored like everyone else.
    // Dec 3, 2026 snapshot: 15 votes, 4 positions, 1 sourced quote = 24; 13 + 8 * 2 + 3 = 32.
    expect(depth['janika-white']).toEqual({ label: 'Strong', percent: 100 });
    expect(depth['edmund-ford-sr']).toEqual({ label: 'Strong', percent: 100 });
    expect(members).toHaveLength(13);
  });
});
