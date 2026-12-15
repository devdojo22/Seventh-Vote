import { describe, expect, it } from 'vitest';
import { makeMember } from '@/test/factories';
import { initials, primaryRole } from './members';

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
