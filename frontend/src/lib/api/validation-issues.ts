import { ApiError } from './http';

export interface ValidationIssue {
  path: string[];
  message: string;
}

function validationIssues(details: unknown, path: string[] = []): ValidationIssue[] {
  if (typeof details === 'string') return [{ path, message: details }];
  if (Array.isArray(details)) {
    return details.flatMap((item, index) =>
      validationIssues(item, typeof item === 'string' ? path : [...path, String(index)]),
    );
  }
  if (typeof details === 'object' && details !== null) {
    return Object.entries(details).flatMap(([key, value]) =>
      validationIssues(value, key === 'non_field_errors' ? path : [...path, key]),
    );
  }
  return [];
}

export function serverValidationIssues(error: unknown): ValidationIssue[] {
  return error instanceof ApiError && error.status === 400 ? validationIssues(error.details) : [];
}
