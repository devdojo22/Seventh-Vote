import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/http';
import type { DossierContent } from './dossier-api';
import {
  dossierFormSchema,
  fromFormValues,
  sameContent,
  saveFailure,
  toFormField,
  toFormValues,
} from './dossier-form';

const RECORD_ID = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
const QUOTE_ID = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const MINUTES = 'https://memphistn.gov/minutes-10-20-26.pdf';

const CONTENT: DossierContent = {
  name: 'Test Member',
  initials: 'TM',
  district: 'District 1',
  leadershipRole: 'none',
  tookOffice: 'January 2024',
  profile: 'Profile text.',
  politicalArchetype: 'Pragmatist',
  politicalStyle: 'Measured',
  committees: [{ committee: 'Budget', role: 'Chair', year: '2026' }],
  issuePositions: [
    {
      topic: 'Data centers',
      stance: 'Cautious',
      stanceLabel: null,
      evidence: 'Spoke at committee',
      sourceName: 'Minutes',
      sourceUrl: MINUTES,
    },
  ],
  keyRecords: [
    {
      lineageId: RECORD_ID,
      title: 'Moratorium vote',
      type: 'vote',
      outcome: 'yes',
      description: 'Voted yes',
      sourceName: 'Minutes',
      sourceUrl: MINUTES,
      date: null,
      datePrecision: 'unknown',
      dateText: '',
    },
  ],
  voiceEvidence: {
    description: 'Direct',
    example: { quote: 'We listen.', context: 'Hearing', sourceName: 'Video', sourceUrl: MINUTES },
    quotes: [
      {
        lineageId: QUOTE_ID,
        text: 'We must listen first.',
        context: 'Committee',
        verbatim: true,
        sourceName: 'Minutes',
        sourceUrl: MINUTES,
      },
    ],
  },
  decisionPattern: {
    votingBloc: 'Swing',
    oppositionTriggers: [{ text: 'Rushed process', inferred: false }],
    persuasionLevers: [{ text: 'Neighborhood input', inferred: true }],
  },
  mayorAlignment: { relationship: 'Independent', example: '', sourceName: '', sourceUrl: '' },
  dataGaps: ['No 2025 attendance record'],
};

function resubmitted(content: DossierContent | null) {
  return { ...toFormValues(content), changeNote: 'Checked sources' };
}

describe('toFormValues / fromFormValues', () => {
  it('saving an unchanged dossier sends back exactly what was loaded', () => {
    expect(sameContent(fromFormValues(resubmitted(CONTENT)), CONTENT)).toBe(true);
  });

  it('keeps each key record’s and quote’s lineageId, so they stay the same item in the next version', () => {
    const sent = fromFormValues(resubmitted(CONTENT));
    expect(sent.keyRecords[0]?.lineageId).toBe(RECORD_ID);
    expect(sent.voiceEvidence.quotes[0]?.lineageId).toBe(QUOTE_ID);
  });

  it('sends no lineageId for a record or quote added in the editor, so the API gives it a new one', () => {
    const values = resubmitted(CONTENT);
    values.keyRecords.push({
      title: 'New vote',
      type: 'vote',
      outcome: 'no',
      description: '',
      date: '2026-10-20',
      datePrecision: 'day',
      dateText: '',
      sourceName: '',
      sourceUrl: '',
    });
    values.quotes.push({ text: 'New quote', context: '', verbatim: false, sourceName: '', sourceUrl: '' });
    const sent = fromFormValues(values);
    expect(sent.keyRecords[1]).not.toHaveProperty('lineageId');
    expect(sent.keyRecords[1]?.date).toBe('2026-10-20');
    expect(sent.voiceEvidence.quotes[1]).not.toHaveProperty('lineageId');
  });

  it('turns the form’s empty choices back into null, as the API stores them', () => {
    const sent = fromFormValues(resubmitted(CONTENT));
    expect(sent.issuePositions[0]?.stanceLabel).toBeNull();
    expect(sent.keyRecords[0]?.date).toBeNull();
  });

  it('a new dossier starts empty, with every section present', () => {
    const sent = fromFormValues(resubmitted(null));
    expect(sent.name).toBe('');
    expect(sent.keyRecords).toEqual([]);
    expect(sent.voiceEvidence.quotes).toEqual([]);
    expect(sent.dataGaps).toEqual([]);
    expect(sent.mayorAlignment).toEqual({ relationship: '', example: '', sourceName: '', sourceUrl: '' });
  });

  it('does not change the loaded dossier when the form is edited', () => {
    const values = toFormValues(CONTENT);
    values.keyRecords[0]!.title = 'Changed';
    values.dataGaps.push({ value: 'New gap' });
    expect(CONTENT.keyRecords[0]?.title).toBe('Moratorium vote');
    expect(CONTENT.dataGaps).toHaveLength(1);
  });
});

describe('dossierFormSchema', () => {
  it('accepts a loaded dossier with a change note', () => {
    expect(dossierFormSchema.safeParse(resubmitted(CONTENT)).success).toBe(true);
  });

  it('requires the name and a change note', () => {
    const result = dossierFormSchema.safeParse({ ...toFormValues(null), changeNote: ' ' });
    const paths = result.error?.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['name', 'changeNote']));
  });

  it('rejects an evidence link that is not a full http(s) URL, and allows an empty one', () => {
    const values = resubmitted(CONTENT);
    values.keyRecords[0]!.sourceUrl = 'memphistn.gov/minutes';
    const bad = dossierFormSchema.safeParse(values);
    expect(bad.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'keyRecords.0.sourceUrl',
    ]);

    values.keyRecords[0]!.sourceUrl = '';
    expect(dossierFormSchema.safeParse(values).success).toBe(true);
  });

  it('rejects the same issue listed twice', () => {
    const values = resubmitted(CONTENT);
    values.issuePositions.push({ ...values.issuePositions[0]! });
    const result = dossierFormSchema.safeParse(values);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'issuePositions.1.topic',
    ]);
  });
});

describe('toFormField', () => {
  it('maps the API’s error paths to the editor’s fields', () => {
    expect(toFormField(['changeNote'])).toBe('changeNote');
    expect(toFormField(['content', 'name'])).toBe('name');
    expect(toFormField(['content', 'keyRecords', '0', 'sourceUrl'])).toBe('keyRecords.0.sourceUrl');
    expect(toFormField(['content', 'voiceEvidence', 'quotes', '1', 'text'])).toBe('quotes.1.text');
    expect(toFormField(['content', 'voiceEvidence', 'description'])).toBe('voiceDescription');
    expect(toFormField(['content', 'voiceEvidence', 'example', 'sourceUrl'])).toBe(
      'voiceExample.sourceUrl',
    );
    expect(toFormField(['content', 'decisionPattern', 'votingBloc'])).toBe('votingBloc');
    expect(toFormField(['content', 'dataGaps', '2'])).toBe('dataGaps.2.value');
  });

  it('returns null for paths the editor has no field for', () => {
    expect(toFormField(['content', 'keyRecords', '0', 'lineageId'])).toBeNull();
    expect(toFormField(['content', 'unknownSection'])).toBeNull();
    expect(toFormField(['member', 'photoUrl'])).toBeNull();
    expect(toFormField(['content'])).toBeNull();
  });
});

describe('sameContent', () => {
  it('ignores key order but not values', () => {
    const sent = fromFormValues(resubmitted(CONTENT));
    const reordered = Object.fromEntries(Object.entries(sent).reverse());
    expect(sameContent(sent, { ...sent, ...reordered })).toBe(true);
    expect(sameContent(sent, { ...sent, profile: 'Different' })).toBe(false);
  });
});

describe('saveFailure', () => {
  it('maps the fields the API rejected to the form’s, in order, leaving out those it has no field for', () => {
    const error = new ApiError(400, 'Validation failed', {
      code: 'validation_error',
      details: {
        changeNote: ['This field may not be blank.'],
        content: {
          keyRecords: [{ lineageId: ['Unknown record.'] }, { sourceUrl: ['Enter a valid URL.'] }],
          dataGaps: { '1': ['Too long.'] },
          unknownSection: ['Not a field.'],
          non_field_errors: ['Something about the whole dossier.'],
        },
        member: { photoUrl: ['Not a field either.'] },
      },
    });
    expect(saveFailure(error)).toEqual({
      fields: [
        { field: 'changeNote', message: 'This field may not be blank.' },
        { field: 'keyRecords.1.sourceUrl', message: 'Enter a valid URL.' },
        { field: 'dataGaps.1.value', message: 'Too long.' },
      ],
      newerVersion: null,
    });
  });

  it('reports the version someone else saved meanwhile, with no fields', () => {
    const conflict = new ApiError(409, 'A newer version exists.', {
      code: 'version_conflict',
      details: { currentVersionNo: 4 },
    });
    expect(saveFailure(conflict)).toEqual({ fields: [], newerVersion: 4 });
  });

  it('reports both when a validation error also carries a conflict', () => {
    const both = new ApiError(400, 'Validation failed', {
      code: 'version_conflict',
      details: { currentVersionNo: 7, changeNote: ['Too long.'] },
    });
    expect(saveFailure(both)).toEqual({
      fields: [{ field: 'changeNote', message: 'Too long.' }],
      newerVersion: 7,
    });
  });

  it('has nothing to show on the form for other failures', () => {
    const nothing = { fields: [], newerVersion: null };
    expect(saveFailure(new NetworkError('Network request failed'))).toEqual(nothing);
    expect(saveFailure(new Error('unexpected'))).toEqual(nothing);
    expect(saveFailure(new ApiError(500, 'Server error', { details: { name: ['x'] } }))).toEqual(
      nothing,
    );
    expect(saveFailure(new ApiError(400, 'Bad request'))).toEqual(nothing);
  });
});
