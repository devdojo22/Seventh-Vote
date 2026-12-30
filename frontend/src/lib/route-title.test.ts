import { describe, expect, it } from 'vitest';
import { documentTitle } from './route-title';

describe('documentTitle', () => {
  it('names the page before the app', () => {
    expect(documentTitle('Dossiers')).toBe('Dossiers · Seventh Vote');
  });

  it('is only the app name on a page without a title', () => {
    expect(documentTitle(undefined)).toBe('Seventh Vote');
  });
});
