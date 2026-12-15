import { describe, expect, it } from 'vitest';
import { TEST_COUNCIL_PROFILE } from '@/test/council-fixtures';
import {
  caveatLines,
  councilProfileFormSchema,
  toCouncilProfile,
  toCouncilProfileFormValues,
  type CouncilProfileFormValues,
} from './council-profile-form';

const EMPTY = toCouncilProfileFormValues(null);

function issues(values: CouncilProfileFormValues): Record<string, string> {
  const result = councilProfileFormSchema.safeParse(values);
  if (result.success) return {};
  return Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message]));
}

describe('council profile form', () => {
  it('a saved profile round-trips through the form unchanged', () => {
    const values = toCouncilProfileFormValues(TEST_COUNCIL_PROFILE);
    expect(issues(values)).toEqual({});
    expect(toCouncilProfile(councilProfileFormSchema.parse(values))).toEqual(TEST_COUNCIL_PROFILE);
  });

  it('an entirely empty form clears the profile', () => {
    expect(issues(EMPTY)).toEqual({});
    expect(toCouncilProfile(EMPTY)).toBeNull();
    expect(toCouncilProfile({ ...EMPTY, sourceCaveats: '\n  \n' })).toBeNull();
  });

  it('a partly filled form keeps the empty parts empty, with no document or warning', () => {
    const profile = toCouncilProfile({ ...EMPTY, termLabel: '2028–31' });
    expect(profile).toMatchObject({
      termLabel: '2028–31',
      snapshotLabel: '',
      rulesOfProcedure: null,
      procedure: { oneShotStakes: null, consentNote: '' },
      research: { sourceCaveats: [], knownLimitations: '' },
    });
  });

  it('line breaks typed in a text area become spaces; caveats split by line', () => {
    const profile = toCouncilProfile({
      ...EMPTY,
      consentNote: 'Any one member\nmay pull it.',
      sourceCaveats: ' First caveat \n\nSecond\ncaveat line ',
    });
    expect(profile?.procedure.consentNote).toBe('Any one member may pull it.');
    expect(profile?.research.sourceCaveats).toEqual(['First caveat', 'Second', 'caveat line']);
    expect(caveatLines('a\r\nb')).toEqual(['a', 'b']);
  });

  it('the Rules of Procedure document needs a name, link text and an https link together', () => {
    expect(issues({ ...EMPTY, documentUrl: 'https://example.gov/rules.pdf' })).toEqual({
      documentName: 'Enter the document name.',
      documentLabel: 'Enter the link text.',
    });
    const named = { ...EMPTY, documentName: 'Rules', documentLabel: 'Council Rules' };
    expect(issues({ ...named, documentUrl: 'http://example.gov' })).toEqual({
      documentUrl: 'Enter a full https:// link.',
    });
    expect(issues({ ...named, documentUrl: '' })).toEqual({
      documentUrl: 'Enter a full https:// link.',
    });
    expect(issues({ ...named, documentUrl: 'https://example.gov/rules.pdf' })).toEqual({});
  });

  it('the final-action warning needs both its title and text, or neither', () => {
    expect(issues({ ...EMPTY, oneShotTitle: 'One-shot stakes' })).toEqual({
      oneShotBody: 'Fill in both the title and the text, or neither.',
    });
    expect(issues({ ...EMPTY, oneShotBody: 'It cannot return.' })).toEqual({
      oneShotTitle: 'Fill in both the title and the text, or neither.',
    });
  });

  it('enforces the same limits as the auth service', () => {
    expect(issues({ ...EMPTY, termLabel: 'x'.repeat(41) })).toHaveProperty('termLabel');
    expect(issues({ ...EMPTY, sourceCaveats: Array(11).fill('c').join('\n') })).toEqual({
      sourceCaveats: 'Use at most 10 caveats.',
    });
    expect(issues({ ...EMPTY, sourceCaveats: 'x'.repeat(301) })).toEqual({
      sourceCaveats: 'Keep each caveat to 300 characters.',
    });
  });
});
