// M4: a session run where some members have no answer, and the errors of a retry.
import { describe, expect, it } from 'vitest';
import { ApiError, ResponseContractError } from '@/lib/api/http';
import { sessionRun } from '@/test/session-fixtures';
import { sessionOutcome, type SimulationFailure } from './simulation-api';
import { canRetrySimulation, describeSimulationError } from './simulation-errors';

const failure: SimulationFailure = {
  memberId: '00000000-0000-4000-8000-0000000000f1',
  memberName: 'Fay Far',
  memberSlug: 'fay-far',
  versionNo: 1,
  code: 'ai_provider_error',
  error: 'The AI service returned an error (HTTP 500).',
};

describe('sessionOutcome', () => {
  it('a done run is counted', () => {
    const outcome = sessionOutcome(sessionRun());
    expect(outcome.state).toBe('done');
  });

  it('a partial run keeps its answers and failed members, with no count yet', () => {
    const run = {
      ...sessionRun(),
      status: 'partial' as const,
      analysis: null,
      failures: [failure],
    };
    const outcome = sessionOutcome(run);
    expect(outcome.state).toBe('partial');
    expect(outcome.run.answers).toHaveLength(2);
    expect(outcome.run.failures).toEqual([failure]);
  });

  it('a partial run without failed members waits for its vote to be counted', () => {
    const outcome = sessionOutcome({ ...sessionRun(), status: 'partial', analysis: null });
    expect(outcome.state).toBe('partial');
    expect(outcome.run.failures).toEqual([]);
  });

  it('a done run without analysis breaks the contract', () => {
    expect(() => sessionOutcome({ ...sessionRun(), analysis: null })).toThrow(
      ResponseContractError,
    );
  });
});

describe('retry errors', () => {
  it('nothing left to retry shows the server message and offers no retry', () => {
    const error = new ApiError(409, 'This run is already running. Wait for it to finish.', {
      code: 'retry_not_available',
    });
    expect(describeSimulationError(error)).toBe(
      'This run is already running. Wait for it to finish.',
    );
    expect(canRetrySimulation(error)).toBe(false);
  });

  it('a provider failure can be retried; running out of credits cannot', () => {
    expect(canRetrySimulation(new ApiError(502, 'x', { code: 'simulation_failed' }))).toBe(true);
    expect(canRetrySimulation(new ApiError(503, 'x', { code: 'ai_credits_exhausted' }))).toBe(
      false,
    );
  });
});
