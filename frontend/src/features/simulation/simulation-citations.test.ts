import { describe, expect, it } from 'vitest';
import type { SimulationCitation } from './simulation-api';
import { citationSourceName } from './simulation-citations';

function citation(overrides: Partial<SimulationCitation> = {}): SimulationCitation {
  return {
    label: 'E1',
    kind: 'key_record',
    text: 'Voted yes on the 2025 budget.',
    sourceName: 'Council minutes, June 2025',
    sourceUrl: 'https://example.gov/minutes.pdf',
    ...overrides,
  };
}

describe('citationSourceName', () => {
  it('uses the source name the evidence was saved with', () => {
    expect(citationSourceName(citation())).toBe('Council minutes, June 2025');
  });

  it('names the kind of evidence when no source name was saved', () => {
    expect(citationSourceName(citation({ sourceName: '' }))).toBe('Key record');
    expect(citationSourceName(citation({ kind: 'voting_bloc', sourceName: '' }))).toBe(
      'Voting bloc',
    );
    expect(citationSourceName(citation({ kind: 'political_style', sourceName: '' }))).toBe(
      'Political style',
    );
  });
});
