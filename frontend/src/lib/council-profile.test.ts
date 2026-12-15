import { describe, expect, it } from 'vitest';
import { TEST_COUNCIL_PROFILE } from '@/test/council-fixtures';
import { makeMember } from '@/test/factories';
import { DEFAULT_PROCEDURE } from '@/lib/simulation/thresholds';
import { councilProfile, NEUTRAL_COUNCIL_TEXT, type WorkspaceInfo } from './council-profile';

const WORKSPACE: WorkspaceInfo = { name: 'Test Council', voteRules: null, councilProfile: null };

const VOTE_RULES = {
  bodySize: 13,
  majorityThreshold: 7,
  actions: [],
  recusal: 'excluded',
  tieBreak: 'fails',
} satisfies NonNullable<WorkspaceInfo['voteRules']>;

describe('councilProfile', () => {
  it('a workspace with a saved profile shows its own text, named after the workspace', () => {
    const { config } = councilProfile([makeMember('a')], {
      ...WORKSPACE,
      councilProfile: TEST_COUNCIL_PROFILE,
    });
    expect(config.councilName).toBe('Test Council');
    expect(config.termLabel).toBe(TEST_COUNCIL_PROFILE.termLabel);
    expect(config.snapshotLabel).toBe(TEST_COUNCIL_PROFILE.snapshotLabel);
    expect(config.rulesOfProcedure).toEqual({
      id: 'rules-of-procedure',
      ...TEST_COUNCIL_PROFILE.rulesOfProcedure,
    });
    expect(config.procedure).toEqual(TEST_COUNCIL_PROFILE.procedure);
    expect(config.research).toEqual(TEST_COUNCIL_PROFILE.research);
  });

  it('a workspace without a profile gets neutral text and no Rules of Procedure link', () => {
    const { config } = councilProfile([makeMember('a')], WORKSPACE);
    expect(config.councilName).toBe('Test Council');
    expect(config.termLabel).toBe('');
    expect(config.snapshotLabel).toBe(NEUTRAL_COUNCIL_TEXT.snapshotLabel);
    expect(config.rulesOfProcedure).toBeNull();
    expect(config.procedure.oneShotStakes).toBeNull();
    expect(config.procedure.consentNote).toBe(NEUTRAL_COUNCIL_TEXT.consentNote);
    expect(config.research).toEqual({ sourceCaveats: [], knownLimitations: '' });
  });

  it('text left empty in a profile falls back to the neutral wording', () => {
    const { config } = councilProfile([makeMember('a')], {
      ...WORKSPACE,
      councilProfile: {
        ...TEST_COUNCIL_PROFILE,
        snapshotLabel: ' ',
        snapshotNote: '',
        procedure: { ...TEST_COUNCIL_PROFILE.procedure, attendanceNote: '', consentNote: '' },
      },
    });
    expect(config.snapshotLabel).toBe(NEUTRAL_COUNCIL_TEXT.snapshotLabel);
    expect(config.snapshotNote).toBe(NEUTRAL_COUNCIL_TEXT.snapshotNote);
    expect(config.procedure.attendanceNote).toBe(NEUTRAL_COUNCIL_TEXT.attendanceNote);
    expect(config.procedure.consentNote).toBe(NEUTRAL_COUNCIL_TEXT.consentNote);
    expect(config.termLabel).toBe(TEST_COUNCIL_PROFILE.termLabel);
  });

  it('nothing depends on which members a workspace holds', () => {
    const memphis = councilProfile([makeMember('jerri-green')], WORKSPACE);
    const other = councilProfile([makeMember('a')], WORKSPACE);
    expect(memphis.config).toEqual(other.config);
  });

  it('every workspace starts from an empty agenda item', () => {
    for (const councilProfileSettings of [null, TEST_COUNCIL_PROFILE]) {
      const { sessionDefaults } = councilProfile([makeMember('a')], {
        ...WORKSPACE,
        councilProfile: councilProfileSettings,
      });
      expect(sessionDefaults.title).toBe('');
      expect(sessionDefaults.desc).toBe('');
      expect(sessionDefaults.ask).toBe('Approval');
    }
  });

  it('seat count comes from the workspace vote rules, else the member count', () => {
    const members = [makeMember('a'), makeMember('b'), makeMember('c')];
    expect(councilProfile(members, WORKSPACE).config.seatCount).toBe(3);
    expect(
      councilProfile(members, { ...WORKSPACE, voteRules: { ...VOTE_RULES, bodySize: 9 } }).config
        .seatCount,
    ).toBe(9);
  });
});

describe('councilProfile with saved vote rules', () => {
  const members = [makeMember('a'), makeMember('b'), makeMember('c')];

  it('builds the rules from the saved actions, not the built-in list', () => {
    const profile = councilProfile(members, {
      name: 'X',
      councilProfile: null,
      voteRules: {
        ...VOTE_RULES,
        actions: [
          {
            id: 'veto_override',
            label: 'Veto override',
            threshold: { type: 'fraction', numerator: 2, denominator: 3, of: 'seats' },
            note: '',
            verified: true,
          },
          {
            id: 'reconsider',
            label: 'Reconsider',
            threshold: { type: 'fraction', numerator: 2, denominator: 3, of: 'present' },
            note: '',
            verified: false,
          },
        ],
      },
    });
    expect(profile.rules.map((r) => r.id)).toEqual(['ordinary', 'veto_override', 'reconsider']);
    expect(profile.rules[1]).toMatchObject({ basis: 'full', needed: 9 });
    expect(profile.rules[2]).toMatchObject({
      basis: 'present',
      fraction: { numerator: 2, denominator: 3 },
    });
  });

  it('no saved actions means ordinary passage only', () => {
    const profile = councilProfile(members, {
      name: 'X',
      councilProfile: null,
      voteRules: VOTE_RULES,
    });
    expect(profile.rules.map((r) => r.id)).toEqual(['ordinary']);
  });

  it('carries the recusal mode and tie-break', () => {
    const profile = councilProfile(members, {
      name: 'X',
      councilProfile: null,
      voteRules: { ...VOTE_RULES, recusal: 'present', tieBreak: 'passes' },
    });
    expect(profile.procedure).toEqual({ recusal: 'present', tieBreak: 'passes' });
    expect(councilProfile(members, WORKSPACE).procedure).toEqual(DEFAULT_PROCEDURE);
  });
});
