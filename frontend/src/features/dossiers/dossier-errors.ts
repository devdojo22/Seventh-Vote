import { describeAccessError } from '@/features/access/access-errors';
import { ApiError } from '@/lib/api/http';
import { serverValidationIssues } from '@/lib/api/validation-issues';

export function currentVersionFromConflict(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== 'version_conflict') return null;
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('currentVersionNo' in details))
    return null;
  return typeof details.currentVersionNo === 'number' ? details.currentVersionNo : null;
}

export function isStatusUnchanged(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'status_unchanged';
}

export class VersionNotFoundError extends Error {
  override readonly name = 'VersionNotFoundError';

  constructor(version: string) {
    super(`This dossier has no version ${version}.`);
  }
}

export function describeDossierError(error: unknown): string {
  if (error instanceof VersionNotFoundError) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 400) {
      return (
        serverValidationIssues(error)[0]?.message ??
        'Some details weren’t accepted. Review the form.'
      );
    }
    if (error.status === 404) {
      return 'This dossier doesn’t exist in this workspace.';
    }
  }
  return describeAccessError(error);
}
