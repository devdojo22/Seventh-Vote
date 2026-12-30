import { describe, expect, it } from 'vitest';
import {
  canShowOfficersFor,
  officersOn,
  officesHeldBy,
  vacantOffices,
  type OfficerTerm,
} from './council-leadership';

const TODAY = '2026-12-31';

function term(overrides: Partial<OfficerTerm> = {}): OfficerTerm {
  return {
    id: 'term-1',
    office: 'chair',
    memberId: 'member-1',
    memberName: 'Dana Data',
    memberArchived: false,
    title: 'Chairwoman',
    start: '2026-01-01',
    end: TODAY,
    sourceLabel: '',
    sourceUrl: '',
    ...overrides,
  };
}

describe('officers whose dossier is archived', () => {
  it('names the current holder while the dossier is active', () => {
    expect(officersOn([term()], TODAY)).toEqual([{ title: 'Chairwoman', name: 'Dana Data' }]);
    expect(vacantOffices([term()], TODAY)).toEqual([]);
  });

  it('shows the office as not set, and vacant, once the dossier is archived', () => {
    const archived = [term({ memberArchived: true })];
    expect(officersOn(archived, TODAY)).toEqual([{ title: 'Chair', name: 'Not set' }]);
    expect(vacantOffices(archived, TODAY)).toEqual(['chair']);
  });
});

describe('officesHeldBy', () => {
  it('lists current and coming offices of that member once each, without ended ones', () => {
    const terms = [
      term({ id: 'a', office: 'viceChair', title: 'Vice Chair', start: '2027-01-01', end: null }),
      term({ id: 'b' }),
      term({ id: 'c', start: '2027-01-01', end: null }),
      term({ id: 'd', office: 'chairEmeritus', title: 'Emeritus', start: null, end: '2025-12-31' }),
      term({ id: 'e', memberId: 'member-2', title: 'Someone else' }),
    ];
    expect(officesHeldBy(terms, 'member-1', TODAY)).toEqual(['Chairwoman', 'Vice Chair']);
  });
});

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
