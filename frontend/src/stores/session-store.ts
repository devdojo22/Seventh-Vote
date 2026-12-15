import { create } from 'zustand';
import { toSessionAnalysis } from '@/features/session/session-analysis';
import { sessionAgenda } from '@/features/session/session-agenda';
import { toSessionComparison } from '@/features/session/session-comparison';
import {
  forgetPendingSession,
  loadPendingSession,
  savePendingSession,
  type PendingOwner,
} from '@/features/session/pending-session-storage';
import {
  answerMemberId,
  compareSession,
  getSimulation,
  retrySession,
  runSession,
  sessionOutcome,
  type SessionOutcome,
  type SimulationFailure,
} from '@/features/simulation/simulation-api';
import { isRetryNotAvailable } from '@/features/simulation/simulation-errors';
import {
  latestRequest,
  simulationErrorStatus,
  type SimulationErrorStatus,
} from '@/features/simulation/simulation-request';
import { ApiError, ResponseContractError } from '@/lib/api/http';
import { participationOf, presentMemberIds } from '@/lib/simulation/member-rows';
import { ruleOrOrdinary } from '@/lib/simulation/thresholds';
import type {
  ActualVote,
  SessionAnalysis,
  SessionComparison,
  SessionInput,
} from '@/types/simulation';
import { useAuthSessionStore } from './auth-session-store';
import { useCouncilStore } from './council-store';

export type SessionStatus =
  { state: 'idle' } | { state: 'loading'; memberCount: number } | SimulationErrorStatus;

export type ComparisonStatus = { state: 'idle' } | { state: 'loading' } | SimulationErrorStatus;

export interface PendingSession {
  runId: string;
  input: SessionInput;
  present: string[];
  answered: number;
  failures: SimulationFailure[];
  message: string;
}

/** The failed members a retry can ask again: not those whose dossier version is gone. */
export function retryableFailures(failures: readonly SimulationFailure[]): SimulationFailure[] {
  return failures.filter((failure) => failure.code !== 'version_unavailable');
}

export interface SessionResult {
  runId: string;
  input: SessionInput;
  analysis: SessionAnalysis;
}

const IDLE = { state: 'idle' } as const;

interface SessionState {
  input: SessionInput | null;
  result: SessionResult | null;
  pending: PendingSession | null;
  completedRuns: number;
  status: SessionStatus;
  comparison: SessionComparison | null;
  comparisonStatus: ComparisonStatus;
  run: (input: SessionInput) => Promise<void>;
  retry: () => Promise<void>;
  retryFailedMembers: () => Promise<void>;
  restorePending: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
  compare: (votes: Readonly<Record<string, ActualVote>>) => Promise<void>;
  clearComparison: () => void;
}

const simulations = latestRequest();
const comparisons = latestRequest();
let lastRequest: 'run' | 'pending' = 'run';

export const useSessionStore = create<SessionState>()((set, get) => ({
  input: null,
  result: null,
  pending: null,
  completedRuns: 0,
  status: IDLE,
  comparison: null,
  comparisonStatus: IDLE,
  run: async (input) => {
    const { members, rules } = useCouncilStore.getState();
    const rule = ruleOrOrdinary(rules, input.actionType);
    const present = presentMemberIds(members, input.attendance);
    const attendance: Record<string, 'absent' | 'recused'> = {};
    for (const member of members) {
      const participation = participationOf(member.id, input.attendance);
      if (participation !== 'present') attendance[member.id] = participation;
    }

    simulations.abort();
    lastRequest = 'run';
    const resolved = { ...input, actionType: rule.id };
    // A kept partial run on another agenda stays kept, but is no longer shown (shownPending).
    set({ input: resolved, status: { state: 'loading', memberCount: present.length } });
    await settle(
      (signal) =>
        runSession(
          sessionAgenda(input, rule),
          { present, attendance, actionRule: rule.id },
          { signal },
        ),
      resolved,
      present,
    );
  },
  retry: async () => {
    const { input, pending } = get();
    if (pending && (lastRequest === 'pending' || !input)) await get().retryFailedMembers();
    else if (input) await get().run(input);
  },
  retryFailedMembers: async () => {
    const { pending } = get();
    if (!pending) return;
    simulations.abort();
    lastRequest = 'pending';
    // 0 when every member answered and only the vote is counted again.
    set({ status: { state: 'loading', memberCount: retryableFailures(pending.failures).length } });
    await settle(
      async (signal) => {
        try {
          return await retrySession(pending.runId, { signal });
        } catch (error) {
          if (!isRetryNotAvailable(error)) throw error;
          const run = await getSimulation(pending.runId, { signal });
          if (run.status === 'running') throw error; // the server's message says to wait for it
          if (run.status === 'failed') throw new RunEnded(error.message);
          return sessionOutcome(run);
        }
      },
      pending.input,
      pending.present,
    );
  },
  restorePending: async () => {
    const { pending, result, status } = get();
    if (pending || result || status.state === 'loading') return;
    const kept = loadPendingSession(pendingOwner());
    if (!kept) return;
    lastRequest = 'pending'; // an error's Retry goes to this run, not a new one
    set({ input: kept.input, pending: kept });
    await simulations.run(
      async (signal) => {
        const run = await getSimulation(kept.runId, { signal });
        if (run.status === 'running') return null;
        if (run.status === 'failed') {
          throw new RunEnded(
            run.error || 'This run can no longer be finished. Run the session again.',
          );
        }
        return checked(sessionOutcome(run), kept.present);
      },
      {
        onDone: (value) => {
          if (value) apply(value, kept.input, kept.present);
        },
        onError: (error) => {
          if (error instanceof ApiError && error.status === 404) {
            forgetPendingSession();
            set({ input: null, pending: null });
            return;
          }
          // A run that can't be finished, or that came back unreadable, is dropped with its reason; any other
          // error (the network) keeps it, and says so: its Retry asks again.
          if (error instanceof ResponseContractError) dropPending();
          failed(error);
        },
      },
    );
  },
  cancel: () => {
    simulations.abort();
    set({ status: IDLE });
  },
  reset: () => {
    simulations.abort();
    comparisons.abort();
    lastRequest = 'run';
    set({
      input: null,
      result: null,
      pending: null,
      status: IDLE,
      comparison: null,
      comparisonStatus: IDLE,
    });
  },
  compare: async (votes) => {
    const { result } = get();
    if (!result) return;
    set({ comparisonStatus: { state: 'loading' } });
    await comparisons.run(
      async (signal) =>
        toSessionComparison(await compareSession(result.runId, votes, { signal }), result.analysis),
      {
        onDone: (comparison) => {
          if (get().result?.runId !== result.runId) return;
          set({ comparison, comparisonStatus: IDLE });
        },
        onError: (error) => {
          set({ comparisonStatus: simulationErrorStatus(error) });
        },
      },
    );
  },
  clearComparison: () => {
    comparisons.abort();
    set({ comparison: null, comparisonStatus: IDLE });
  },
}));

function pendingOwner(): PendingOwner | null {
  const userId = useAuthSessionStore.getState().user?.id;
  const workspaceId = useCouncilStore.getState().workspaceId;
  return userId && workspaceId ? { userId, workspaceId } : null;
}

interface CheckedOutcome {
  outcome: SessionOutcome;
  analysis: SessionAnalysis | null;
}

/** Checks a counted run has an answer from every member in `present` (those pitched) and builds its analysis. */
function checked(outcome: SessionOutcome, present: readonly string[]): CheckedOutcome {
  if (outcome.state === 'partial') return { outcome, analysis: null };
  const answered = new Set(outcome.run.answers.map(answerMemberId));
  if (!present.every((id) => answered.has(id))) {
    throw new ResponseContractError('The run is missing an answer for a present member');
  }
  const { members, rules } = useCouncilStore.getState();
  return { outcome, analysis: toSessionAnalysis(outcome.run, members, rules) };
}

function apply(
  { outcome, analysis }: CheckedOutcome,
  input: SessionInput,
  present: readonly string[],
): void {
  const set = useSessionStore.setState;
  if (outcome.state === 'partial' || !analysis) {
    const pending: PendingSession = {
      runId: outcome.run.id,
      input,
      present: [...present],
      answered: outcome.run.answers.length,
      failures: outcome.run.failures,
      message: outcome.run.error,
    };
    savePendingSession(pendingOwner(), pending);
    set({ pending, status: IDLE });
    return;
  }
  forgetPendingSession();
  comparisons.abort();
  set((s) => ({
    result: { runId: outcome.run.id, input, analysis },
    pending: null,
    status: IDLE,
    completedRuns: s.completedRuns + 1,
    comparison: null,
    comparisonStatus: IDLE,
  }));
}

async function settle(
  request: (signal: AbortSignal) => Promise<SessionOutcome>,
  input: SessionInput,
  present: readonly string[],
): Promise<void> {
  await simulations.run(async (signal) => checked(await request(signal), present), {
    onDone: (value) => {
      apply(value, input, present);
    },
    onError: failed,
  });
}

/** The partial run can't be finished any more (the server ended it): it is dropped, with the server's reason. */
class RunEnded extends Error {
  override readonly name = 'RunEnded';
}

function dropPending(): void {
  forgetPendingSession();
  useSessionStore.setState({ pending: null });
}

function failed(error: unknown): void {
  if (error instanceof RunEnded) {
    dropPending();
    useSessionStore.setState({
      status: { state: 'error', message: error.message, retryable: false },
    });
    return;
  }
  useSessionStore.setState({ status: simulationErrorStatus(error) });
}

/** The kept partial run, while the page holds its agenda: a later run on another agenda hides it (it stays kept,
 * and comes back with its agenda after a reload). */
export function shownPending(
  state: Pick<SessionState, 'pending' | 'input'>,
): PendingSession | null {
  const { pending, input } = state;
  if (!pending) return null;
  return !input || canonical(input) === canonical(pending.input) ? pending : null;
}

/** JSON with object keys sorted, to compare two inputs whatever order their keys were set in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${fields.map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}
