import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentUser } from '@/features/auth/auth-api';
import {
  getSimulation,
  retrySession,
  runSession,
  type SimulationFailure,
  type SimulationRun,
} from '@/features/simulation/simulation-api';
import { ApiError } from '@/lib/api/http';
import { makeAnswer, makeMember } from '@/test/factories';
import {
  dana,
  eli,
  fay,
  members,
  ORDINARY,
  SESSION_INPUT,
  sessionRun,
} from '@/test/session-fixtures';
import { useAuthSessionStore } from './auth-session-store';
import { useCouncilStore } from './council-store';
import { shownPending, useSessionStore } from './session-store';

vi.mock('@/features/auth/auth-session', () => ({
  withAccessToken: <T>(request: (accessToken: string) => Promise<T>): Promise<T> =>
    request('test-token'),
}));
vi.mock('@/features/session/session-analysis', () => ({
  toSessionAnalysis: () => ({ counted: true }),
}));
vi.mock('@/features/simulation/simulation-api', async (importActual) => ({
  ...(await importActual<typeof import('@/features/simulation/simulation-api')>()),
  runSession: vi.fn(),
  retrySession: vi.fn(),
  getSimulation: vi.fn(),
}));

const INPUT = { ...SESSION_INPUT, attendance: { [fay.id]: 'recused' as const } };

const eliFailure: SimulationFailure = {
  memberId: '00000000-0000-4000-8000-0000000000e1',
  memberName: eli.name,
  memberSlug: eli.id,
  versionNo: 1,
  code: 'ai_timeout',
  error: 'The AI service took too long to answer.',
};

function partialRun(): SimulationRun {
  return {
    ...sessionRun(),
    status: 'partial',
    error: '1 of 2 members have no answer.',
    answers: [makeAnswer(dana, 'Lean Support')],
    failures: [eliFailure],
    analysis: null,
  };
}

function retryNotAvailable(): ApiError {
  return new ApiError(409, 'This run has no failed members to retry.', {
    code: 'retry_not_available',
  });
}

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

function loadCouncil(list = members): void {
  useCouncilStore.setState({
    workspaceId: 'ws-1',
    status: 'ready',
    members: list,
    membersById: Object.fromEntries(list.map((m) => [m.id, m])),
    rules: [ORDINARY],
  });
}

function reload(): void {
  useSessionStore.getState().reset();
  useSessionStore.setState({ completedRuns: 0 });
}

async function partialSession(): Promise<void> {
  vi.mocked(runSession).mockResolvedValue({ state: 'partial', run: partialRun() });
  await useSessionStore.getState().run(INPUT);
}

beforeEach(() => {
  vi.stubGlobal('window', { sessionStorage: memoryStorage() });
  useAuthSessionStore.setState({ user: { id: 'user-1' } as CurrentUser });
  loadCouncil();
  reload();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('a partial session run', () => {
  it('keeps the members pitched, from the run, for the retry', async () => {
    await partialSession();
    expect(useSessionStore.getState().pending?.present).toEqual([dana.id, eli.id]);
  });

  it('is restored after a reload, so its retry is not lost', async () => {
    await partialSession();
    reload();
    vi.mocked(getSimulation).mockResolvedValue(partialRun());

    await useSessionStore.getState().restorePending();

    const { pending, input } = useSessionStore.getState();
    expect(pending?.runId).toBe(partialRun().id);
    expect(pending?.failures).toEqual([eliFailure]);
    expect(input).toEqual({ ...INPUT, actionType: ORDINARY.id });
  });

  it('shows the counted result on restore when the run finished on the server meanwhile', async () => {
    await partialSession();
    reload();
    vi.mocked(getSimulation).mockResolvedValue(sessionRun());

    await useSessionStore.getState().restorePending();

    const state = useSessionStore.getState();
    expect(state.pending).toBeNull();
    expect(state.result?.runId).toBe(sessionRun().id);
    reload();
    await useSessionStore.getState().restorePending();
    expect(useSessionStore.getState().pending).toBeNull();
  });

  it('is not restored for another workspace', async () => {
    await partialSession();
    reload();
    useCouncilStore.setState({ workspaceId: 'ws-2' });

    await useSessionStore.getState().restorePending();

    expect(useSessionStore.getState().pending).toBeNull();
    expect(getSimulation).not.toHaveBeenCalled();
  });

  it('shows the finished run when a retry the page stopped waiting for already completed it', async () => {
    await partialSession();
    vi.mocked(retrySession).mockRejectedValue(retryNotAvailable());
    vi.mocked(getSimulation).mockResolvedValue(sessionRun());

    await useSessionStore.getState().retryFailedMembers();

    const state = useSessionStore.getState();
    expect(state.status).toEqual({ state: 'idle' });
    expect(state.pending).toBeNull();
    expect(state.result?.runId).toBe(sessionRun().id);
  });

  it('keeps the run pending, with the server message, while that retry is still running', async () => {
    await partialSession();
    vi.mocked(retrySession).mockRejectedValue(
      new ApiError(409, 'This run is already running. Wait for it to finish.', {
        code: 'retry_not_available',
      }),
    );
    vi.mocked(getSimulation).mockResolvedValue({ ...partialRun(), status: 'running' });

    await useSessionStore.getState().retryFailedMembers();

    const state = useSessionStore.getState();
    expect(state.pending?.runId).toBe(partialRun().id);
    expect(state.status.state).toBe('error');
    expect(state.status.state === 'error' && state.status.message).toContain('already running');
  });

  it('stays retryable when a new run fails, and that error’s retry runs the new agenda again', async () => {
    await partialSession();
    const edited = { ...INPUT, title: 'Edited agenda' };
    vi.mocked(runSession).mockRejectedValue(new ApiError(502, 'Bad gateway'));

    await useSessionStore.getState().run(edited);

    expect(useSessionStore.getState().pending?.runId).toBe(partialRun().id);
    expect(shownPending(useSessionStore.getState())).toBeNull();
    reload();
    vi.mocked(getSimulation).mockResolvedValue(partialRun());
    await useSessionStore.getState().restorePending();
    expect(useSessionStore.getState().pending?.runId).toBe(partialRun().id);

    vi.mocked(runSession).mockRejectedValue(new ApiError(502, 'Bad gateway'));
    await useSessionStore.getState().run(edited);
    vi.mocked(runSession).mockResolvedValue({ state: 'done', run: sessionRun() });
    await useSessionStore.getState().retry();

    expect(vi.mocked(runSession).mock.lastCall?.[0].title).toBe('Edited agenda');
    expect(retrySession).not.toHaveBeenCalled();
    expect(useSessionStore.getState().pending).toBeNull();
  });

  it('is shown only beside its own agenda', async () => {
    await partialSession();
    expect(shownPending(useSessionStore.getState())?.runId).toBe(partialRun().id);
    const { attendance, ...rest } = INPUT;
    const reordered = { attendance, ...rest };
    expect(shownPending({ ...useSessionStore.getState(), input: reordered })).not.toBeNull();
    expect(
      shownPending({ ...useSessionStore.getState(), input: { ...INPUT, title: 'B' } }),
    ).toBeNull();
  });

  it('is dropped, with the server’s reason, when the server has ended it', async () => {
    await partialSession();
    reload();
    vi.mocked(getSimulation).mockResolvedValue({
      ...partialRun(),
      status: 'failed',
      error: 'This run was cut off before it finished and has nothing left to retry. Run it again.',
    });

    await useSessionStore.getState().restorePending();

    const state = useSessionStore.getState();
    expect(state.pending).toBeNull();
    expect(state.status).toEqual({
      state: 'error',
      message:
        'This run was cut off before it finished and has nothing left to retry. Run it again.',
      retryable: false,
    });
    reload();
    await useSessionStore.getState().restorePending();
    expect(useSessionStore.getState().pending).toBeNull();
  });

  it('is kept when it can’t be checked on restore, says so, and that error’s retry goes to it', async () => {
    await partialSession();
    reload();
    vi.mocked(getSimulation).mockRejectedValue(new TypeError('Failed to fetch'));

    await useSessionStore.getState().restorePending();

    expect(useSessionStore.getState().pending?.runId).toBe(partialRun().id);
    expect(useSessionStore.getState().status.state).toBe('error');
    vi.mocked(retrySession).mockResolvedValue({ state: 'done', run: sessionRun() });
    await useSessionStore.getState().retry();
    expect(retrySession).toHaveBeenCalledWith(partialRun().id, expect.anything());
    expect(runSession).toHaveBeenCalledTimes(1);
  });

  it('is dropped when a retry finds the server has ended it', async () => {
    await partialSession();
    vi.mocked(retrySession).mockRejectedValue(
      new ApiError(
        409,
        'A member’s dossier version can no longer be read. Run the session again.',
        {
          code: 'retry_not_available',
        },
      ),
    );
    vi.mocked(getSimulation).mockResolvedValue({ ...partialRun(), status: 'failed' });

    await useSessionStore.getState().retryFailedMembers();

    expect(useSessionStore.getState().pending).toBeNull();
    expect(useSessionStore.getState().status).toMatchObject({ state: 'error', retryable: false });
  });

  it('whose members all answered but whose vote wasn’t counted is only counted on retry', async () => {
    vi.mocked(runSession).mockResolvedValue({
      state: 'partial',
      run: { ...partialRun(), answers: sessionRun().answers, failures: [] },
    });
    await useSessionStore.getState().run(INPUT);
    expect(useSessionStore.getState().pending?.failures).toEqual([]);

    let counting: unknown;
    vi.mocked(retrySession).mockImplementation(() => {
      counting = useSessionStore.getState().status;
      return Promise.resolve({ state: 'done', run: sessionRun() });
    });
    await useSessionStore.getState().retryFailedMembers();

    expect(counting).toEqual({ state: 'loading', memberCount: 0 });
    expect(useSessionStore.getState().result?.runId).toBe(sessionRun().id);
  });

  it('is counted on retry even when the council changed since the run', async () => {
    await partialSession();
    loadCouncil([...members, makeMember('gus')]);
    vi.mocked(retrySession).mockResolvedValue({ state: 'done', run: sessionRun() });

    await useSessionStore.getState().retryFailedMembers();

    const state = useSessionStore.getState();
    expect(state.status).toEqual({ state: 'idle' });
    expect(state.result?.runId).toBe(sessionRun().id);
  });
});

describe('the restored-run counter that refills the Session form', () => {
  const restoredRuns = () => useSessionStore.getState().restoredRuns;

  it('is bumped when a kept run is restored, with that run’s agenda as the input', async () => {
    await partialSession();
    reload();
    vi.mocked(getSimulation).mockResolvedValue(partialRun());
    const before = restoredRuns();

    const restoring = useSessionStore.getState().restorePending();
    expect(restoredRuns()).toBe(before + 1);
    expect(useSessionStore.getState().input).toEqual({ ...INPUT, actionType: ORDINARY.id });
    await restoring;

    expect(restoredRuns()).toBe(before + 1);
  });

  it('is bumped even when the restored run is then found gone, as its agenda was already put back', async () => {
    await partialSession();
    reload();
    vi.mocked(getSimulation).mockRejectedValue(new ApiError(404, 'Not found'));
    const before = restoredRuns();

    await useSessionStore.getState().restorePending();

    expect(restoredRuns()).toBe(before + 1);
    expect(useSessionStore.getState().pending).toBeNull();
  });

  it('is not bumped when there is no kept run to restore', async () => {
    const before = restoredRuns();

    await useSessionStore.getState().restorePending();

    expect(restoredRuns()).toBe(before);
    expect(getSimulation).not.toHaveBeenCalled();
  });

  it('is not bumped for a kept run from another workspace', async () => {
    await partialSession();
    reload();
    useCouncilStore.setState({ workspaceId: 'ws-2' });
    const before = restoredRuns();

    await useSessionStore.getState().restorePending();

    expect(restoredRuns()).toBe(before);
  });

  it('is not bumped when the page already holds the run (navigating back, not reloading)', async () => {
    await partialSession();
    const before = restoredRuns();

    await useSessionStore.getState().restorePending();

    expect(restoredRuns()).toBe(before);
    expect(getSimulation).not.toHaveBeenCalled();
  });

  it('is not bumped by running, retrying or a partial result, so the form keeps what the user typed', async () => {
    const before = restoredRuns();

    await partialSession();
    vi.mocked(retrySession).mockResolvedValue({ state: 'done', run: sessionRun() });
    await useSessionStore.getState().retryFailedMembers();
    vi.mocked(runSession).mockResolvedValue({ state: 'done', run: sessionRun() });
    await useSessionStore.getState().run(INPUT);

    expect(restoredRuns()).toBe(before);
    expect(useSessionStore.getState().result?.runId).toBe(sessionRun().id);
  });
});
