import { describeDossierError } from '@/features/dossiers/dossier-errors';
import { ApiError } from '@/lib/api/http';

export function describeOfficerError(error: unknown): string {
  if (error instanceof ApiError && error.status === 404) {
    return 'This officer term no longer exists; someone may have removed it.';
  }
  return describeDossierError(error);
}
