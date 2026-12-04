import { create } from 'zustand';
import {
  prepAgenda,
  prepPlace,
  type PrepBrief,
  type PrepSession,
  type PrepValues,
} from '@/features/prep/prep-brief';
import { answerMemberId, runSimulation } from '@/features/simulation/simulation-api';
import {
  latestRequest,
  simulationErrorStatus,
  type SimulationErrorStatus,
} from '@/features/simulation/simulation-request';
import { ResponseContractError } from '@/lib/api/http';
import { useCouncilStore } from './council-store';

export type PrepStatus =
  { state: 'idle' } | { state: 'loading'; memberName: string } | SimulationErrorStatus;

const IDLE: PrepStatus = { state: 'idle' };

interface PrepState {
  values: PrepValues;
  session: PrepSession | null;
  brief: PrepBrief | null;
  status: PrepStatus;
  loadFromSession: (session: PrepSession) => void;
  build: (values: PrepValues) => Promise<void>;
  retry: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
}

const simulations = latestRequest();

function initialPrep(): Pick<PrepState, 'values' | 'session' | 'brief' | 'status'> {
  const { members, sessionDefaults } = useCouncilStore.getState();
  return {
    values: {
      memberId: members[0]?.id ?? '',
      category: sessionDefaults.category,
      ask: sessionDefaults.ask,
      pitch: sessionDefaults.desc,
    },
    session: null,
    brief: null,
    status: IDLE,
  };
}

export const usePrepStore = create<PrepState>()((set, get) => ({
  ...initialPrep(),
  reset: () => {
    simulations.abort();
    set(initialPrep());
  },
  loadFromSession: (session) =>
    set((state) => ({
      session,
      values: {
        ...state.values,
        category: session.input.category,
        ask: session.input.ask,
        pitch: session.input.desc,
      },
    })),
  build: async (values) => {
    const member = useCouncilStore.getState().membersById[values.memberId];
    if (!member) return;
    const { session } = get();

    set({ values, status: { state: 'loading', memberName: member.name } });
    await simulations.run(
      async (signal) => {
        const run = await runSimulation(prepAgenda(values, session), [member.id], { signal });
        const answer = run.answers.find((a) => answerMemberId(a) === member.id);
        if (!answer) throw new ResponseContractError('The run has no answer for this member');
        return answer;
      },
      {
        onDone: (answer) => {
          set({ brief: { answer, place: prepPlace(values, session), values }, status: IDLE });
        },
        onError: (error) => {
          set({ status: simulationErrorStatus(error) });
        },
      },
    );
  },
  retry: () => get().build(get().values),
  cancel: () => {
    simulations.abort();
    set({ status: IDLE });
  },
}));
