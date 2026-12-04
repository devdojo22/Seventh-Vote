import { create } from 'zustand';
import { toSessionAnalysis } from '@/features/session/session-analysis';
import { sessionAgenda } from '@/features/session/session-agenda';
import { toSessionComparison } from '@/features/session/session-comparison';
import { answerMemberId, compareSession, runSession } from '@/features/simulation/simulation-api';
import {
  latestRequest,
  simulationErrorStatus,
  type SimulationErrorStatus,
} from '@/features/simulation/simulation-request';
import { ResponseContractError } from '@/lib/api/http';
import { participationOf, presentMemberIds } from '@/lib/simulation/member-rows';
import { ruleOrOrdinary } from '@/lib/simulation/thresholds';
import type {
  ActualVote,
  SessionAnalysis,
  SessionComparison,
  SessionInput,
} from '@/types/simulation';
import { useCouncilStore } from './council-store';

export type SessionStatus =
  { state: 'idle' } | { state: 'loading'; memberCount: number } | SimulationErrorStatus;

export type ComparisonStatus = { state: 'idle' } | { state: 'loading' } | SimulationErrorStatus;

export interface SessionResult {
  runId: string;
  input: SessionInput;
  analysis: SessionAnalysis;
}

const IDLE = { state: 'idle' } as const;

interface SessionState {
  input: SessionInput | null;
  result: SessionResult | null;
  completedRuns: number;
  status: SessionStatus;
  comparison: SessionComparison | null;
  comparisonStatus: ComparisonStatus;
  run: (input: SessionInput) => Promise<void>;
  retry: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
  compare: (votes: Readonly<Record<string, ActualVote>>) => Promise<void>;
  clearComparison: () => void;
}

const simulations = latestRequest();
const comparisons = latestRequest();

export const useSessionStore = create<SessionState>()((set, get) => ({
  input: null,
  result: null,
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
    set({ input, status: { state: 'loading', memberCount: present.length } });
    await simulations.run(
      async (signal) => {
        const run = await runSession(
          sessionAgenda(input, rule),
          { present, attendance, actionRule: rule.id },
          { signal },
        );
        const answered = new Set(run.answers.map(answerMemberId));
        if (!present.every((id) => answered.has(id))) {
          throw new ResponseContractError('The run is missing an answer for a present member');
        }
        return { runId: run.id, analysis: toSessionAnalysis(run, members, rules) };
      },
      {
        onDone: ({ runId, analysis }) => {
          comparisons.abort();
          set((s) => ({
            result: { runId, input: { ...input, actionType: rule.id }, analysis },
            status: IDLE,
            completedRuns: s.completedRuns + 1,
            comparison: null,
            comparisonStatus: IDLE,
          }));
        },
        onError: (error) => {
          set({ status: simulationErrorStatus(error) });
        },
      },
    );
  },
  retry: async () => {
    const { input } = get();
    if (input) await get().run(input);
  },
  cancel: () => {
    simulations.abort();
    set({ status: IDLE });
  },
  reset: () => {
    simulations.abort();
    comparisons.abort();
    set({ input: null, result: null, status: IDLE, comparison: null, comparisonStatus: IDLE });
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
