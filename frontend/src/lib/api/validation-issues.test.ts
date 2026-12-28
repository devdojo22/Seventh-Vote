import { describe, expect, it } from 'vitest';
import { ApiError } from './http';
import { serverValidationIssues } from './validation-issues';

describe('serverValidationIssues', () => {
  it('lists every nested Django REST framework message with where it applies', () => {
    const error = new ApiError(400, 'Validation failed', {
      code: 'validation_error',
      details: {
        changeNote: ['This field may not be blank.'],
        content: {
          keyRecords: [{}, { sourceUrl: ['Enter a valid URL.'] }],
          voiceEvidence: { quotes: { '0': { text: ['This field is required.'] } } },
          non_field_errors: ['Something about the whole dossier.'],
        },
      },
    });
    expect(serverValidationIssues(error)).toEqual([
      { path: ['changeNote'], message: 'This field may not be blank.' },
      { path: ['content', 'keyRecords', '1', 'sourceUrl'], message: 'Enter a valid URL.' },
      {
        path: ['content', 'voiceEvidence', 'quotes', '0', 'text'],
        message: 'This field is required.',
      },
      { path: ['content'], message: 'Something about the whole dossier.' },
    ]);
  });

  it('is empty for anything that is not a 400', () => {
    expect(
      serverValidationIssues(new ApiError(409, 'Conflict', { details: { a: ['b'] } })),
    ).toEqual([]);
    expect(serverValidationIssues(new Error('network'))).toEqual([]);
  });
});
