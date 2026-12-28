import { describe, expect, it } from 'vitest';
import { canShowOfficersFor } from './council-leadership';

const ACTIVE = '0b8f2f6e-4f7a-4c1e-9d7e-1a2b3c4d5e6f';
const OTHER = '7c1d9e2a-3b4f-4a6c-8e9d-6f5e4d3c2b1a';

describe('canShowOfficersFor', () => {
  it('shows officers on the settings page of the active workspace', () => {
    expect(canShowOfficersFor(ACTIVE, ACTIVE)).toBe(true);
  });

  it('does not show officers on the settings page of another workspace', () => {
    expect(canShowOfficersFor(OTHER, ACTIVE)).toBe(false);
  });

  it('does not show officers when no workspace is active', () => {
    expect(canShowOfficersFor(OTHER, null)).toBe(false);
  });

  it('does not treat an empty page id as the active workspace', () => {
    expect(canShowOfficersFor('', null)).toBe(false);
    expect(canShowOfficersFor('', ACTIVE)).toBe(false);
  });
});
