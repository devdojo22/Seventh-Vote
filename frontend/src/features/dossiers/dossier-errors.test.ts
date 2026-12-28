import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/http';
import {
  currentVersionFromConflict,
  describeDossierError,
  isStatusUnchanged,
  VersionNotFoundError,
} from './dossier-errors';

describe('currentVersionFromConflict', () => {
  it('reads the newer version number from a version conflict', () => {
    const error = new ApiError(409, 'Saved by someone else', {
      code: 'version_conflict',
      details: { currentVersionNo: 4 },
    });
    expect(currentVersionFromConflict(error)).toBe(4);
  });

  it('is null for other errors or a malformed conflict', () => {
    expect(currentVersionFromConflict(new ApiError(409, 'x', { code: 'dossier_archived' }))).toBeNull();
    expect(
      currentVersionFromConflict(new ApiError(409, 'x', { code: 'version_conflict', details: {} })),
    ).toBeNull();
    expect(
      currentVersionFromConflict(
        new ApiError(409, 'x', { code: 'version_conflict', details: { currentVersionNo: '4' } }),
      ),
    ).toBeNull();
    expect(currentVersionFromConflict(new Error('x'))).toBeNull();
  });
});

describe('isStatusUnchanged', () => {
  it('recognises only the status_unchanged conflict', () => {
    expect(isStatusUnchanged(new ApiError(409, 'x', { code: 'status_unchanged' }))).toBe(true);
    expect(isStatusUnchanged(new ApiError(409, 'x', { code: 'version_conflict' }))).toBe(false);
  });
});

describe('describeDossierError', () => {
  it('shows the first field message for a refused save', () => {
    const error = new ApiError(400, 'Validation failed', {
      details: { content: { name: ['This field is required.'] } },
    });
    expect(describeDossierError(error)).toBe('This field is required.');
  });

  it('falls back to a general message when a 400 has no details', () => {
    expect(describeDossierError(new ApiError(400, 'Bad request'))).toBe(
      'Some details weren’t accepted. Review the form.',
    );
  });

  it('says the dossier is not in this workspace for a 404, without revealing more', () => {
    expect(describeDossierError(new ApiError(404, 'Not found'))).toBe(
      'This dossier doesn’t exist in this workspace.',
    );
  });

  it('explains a missing version', () => {
    expect(describeDossierError(new VersionNotFoundError('7'))).toBe('This dossier has no version 7.');
  });
});
