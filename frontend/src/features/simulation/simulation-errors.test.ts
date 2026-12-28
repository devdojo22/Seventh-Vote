import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError, ResponseContractError } from '@/lib/api/http';
import {
  canRetrySimulation,
  describeSimulationError,
  isAiCreditsExhausted,
  isLlmNotConfigured,
  isRetryNotAvailable,
} from './simulation-errors';

const notConfigured = new ApiError(503, 'AI simulation is not configured.', {
  code: 'llm_not_configured',
});
const failed = new ApiError(502, 'The AI service returned an error (HTTP 500).', {
  code: 'simulation_failed',
  details: { runId: '00000000-0000-4000-8000-0000000000aa' },
});

describe('isLlmNotConfigured', () => {
  it('recognises only the llm_not_configured code', () => {
    expect(isLlmNotConfigured(notConfigured)).toBe(true);
    expect(isLlmNotConfigured(failed)).toBe(false);
    expect(isLlmNotConfigured(new ApiError(503, 'Unavailable'))).toBe(false);
    expect(isLlmNotConfigured(new Error('llm_not_configured'))).toBe(false);
  });
});

describe('describeSimulationError', () => {
  it('tells the user an administrator has to add the AI key', () => {
    expect(describeSimulationError(notConfigured)).toBe(
      'AI simulation isn’t set up on this server yet. Ask your administrator to add the AI key.',
    );
  });

  it('shows a general message for a failed run, not the server’s technical reason', () => {
    expect(describeSimulationError(failed)).toBe(
      'The AI simulation didn’t finish. Try again in a moment.',
    );
  });

  it('explains an answer the page could not read', () => {
    expect(describeSimulationError(new ResponseContractError('Unexpected response'))).toBe(
      'The simulation returned an answer this page can’t read. Try again in a moment.',
    );
  });

  it('shows the first agenda field the server refused', () => {
    const error = new ApiError(400, 'Validation failed', {
      code: 'validation_error',
      details: { agenda: { title: ['This field may not be blank.'] } },
    });
    expect(describeSimulationError(error)).toBe('This field may not be blank.');
  });

  it('falls back to the access messages for other errors', () => {
    expect(describeSimulationError(new ApiError(401, 'Unauthorized'))).toBe(
      'Your session ended. Sign in again to continue.',
    );
    expect(describeSimulationError(new ApiError(403, 'Forbidden'))).toBe(
      'You don’t have permission to do this in this workspace.',
    );
    expect(describeSimulationError(new NetworkError('Network request failed'))).toBe(
      'Can’t reach Seventh Vote. Check your connection and try again.',
    );
    expect(describeSimulationError(new Error('boom'))).toBe(
      'Something went wrong. Please try again in a moment.',
    );
  });

  it('reports a missing run with the server’s message, not as a missing dossier', () => {
    expect(describeSimulationError(new ApiError(404, 'Not found.'))).toBe('Not found.');
  });
});

const creditsGone = new ApiError(
  503,
  'This workspace has used its AI credits for now. Email support@example.test to add more, then run the simulation again.',
  { code: 'ai_credits_exhausted' },
);
const retryGone = new ApiError(409, 'This run has nothing left to retry.', {
  code: 'retry_not_available',
});

describe('credit and retry errors', () => {
  it('recognises each code only on an ApiError', () => {
    expect(isAiCreditsExhausted(creditsGone)).toBe(true);
    expect(isAiCreditsExhausted(failed)).toBe(false);
    expect(isAiCreditsExhausted(new Error('ai_credits_exhausted'))).toBe(false);
    expect(isRetryNotAvailable(retryGone)).toBe(true);
    expect(isRetryNotAvailable(creditsGone)).toBe(false);
  });

  it('shows the server’s credits message, which names the support email', () => {
    expect(describeSimulationError(creditsGone)).toBe(creditsGone.message);
  });

  it('offers no retry while the credits are gone or the run cannot be retried', () => {
    expect(canRetrySimulation(creditsGone)).toBe(false);
    expect(canRetrySimulation(retryGone)).toBe(false);
  });
});

describe('canRetrySimulation', () => {
  it('offers a retry for failures that can pass on a second try', () => {
    expect(canRetrySimulation(failed)).toBe(true);
    expect(canRetrySimulation(new ResponseContractError('Unexpected response'))).toBe(true);
    expect(canRetrySimulation(new NetworkError('Network request failed'))).toBe(true);
    expect(canRetrySimulation(new ApiError(429, 'Too many requests'))).toBe(true);
  });

  it('offers no retry when trying again cannot help', () => {
    expect(canRetrySimulation(notConfigured)).toBe(false);
    expect(canRetrySimulation(new ApiError(400, 'Validation failed'))).toBe(false);
    expect(canRetrySimulation(new ApiError(401, 'Unauthorized'))).toBe(false);
    expect(canRetrySimulation(new ApiError(403, 'Forbidden'))).toBe(false);
  });
});
