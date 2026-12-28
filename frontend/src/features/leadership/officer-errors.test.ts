import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/http';
import { describeOfficerError } from './officer-errors';

describe('describeOfficerError', () => {
  it('says the officer term is gone on a 404, not that a dossier is missing', () => {
    const message = describeOfficerError(new ApiError(404, 'Not found.'));

    expect(message).toBe('This officer term no longer exists; someone may have removed it.');
    expect(message).not.toMatch(/dossier/i);
  });

  it('keeps the first validation message the server gave for a refused save', () => {
    const refused = new ApiError(400, 'Validation failed', {
      code: 'validation_error',
      details: { memberId: ['This member is not in this workspace.'] },
    });

    expect(describeOfficerError(refused)).toBe('This member is not in this workspace.');
  });

  it('keeps the shared wording for other errors', () => {
    expect(describeOfficerError(new ApiError(400, 'Validation failed'))).toBe(
      'Some details weren’t accepted. Review the form.',
    );
    expect(describeOfficerError(new ApiError(403, 'Forbidden'))).toBe(
      'You don’t have permission to do this in this workspace.',
    );
    expect(describeOfficerError(new NetworkError('Network request failed'))).toBe(
      'Can’t reach Seventh Vote. Check your connection and try again.',
    );
  });
});
