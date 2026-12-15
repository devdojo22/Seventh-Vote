import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, ResponseContractError } from '@/lib/api/http';
import { serverAnalysis } from '@/test/session-fixtures';
import {
  compareSession,
  getSimulation,
  listSimulations,
  retrySession,
  runSession,
  runSimulation,
} from './simulation-api';

// The real schemas and apiRequest run; only the sign-in and the network are replaced.
vi.mock('@/features/auth/auth-session', () => ({
  withAccessToken: <T>(request: (accessToken: string) => Promise<T>): Promise<T> =>
    request('test-token'),
}));

const RUN_ID = '00000000-0000-4000-8000-0000000000aa';
const MEMBER_ID = '00000000-0000-4000-8000-000000000001';
const VERSION_ID = '00000000-0000-4000-8000-000000000002';

type Json = Record<string, unknown>;

function answer(overrides: Json = {}): Json {
  return {
    memberId: MEMBER_ID,
    memberName: 'Dana Data',
    memberSlug: 'dana-data',
    dossierVersionId: VERSION_ID,
    versionNo: 3,
    stance: 'Lean Support',
    confidence: 'Medium',
    answer: 'I can support this if the district sees the jobs.',
    reasoning: 'Her record on permits.',
    concerns: ['Water use'],
    levers: ['Local hiring'],
    questions: ['How many jobs?'],
    citations: [
      {
        label: 'E1',
        kind: 'key_record',
        text: 'Voted yes on the 2025 permit reform.',
        sourceName: 'Council minutes',
        sourceUrl: 'https://example.gov/minutes.pdf',
      },
    ],
    checks: [],
    district: 'District 1',
    basis: 'approved',
    dataGaps: [],
    snapshot: 'recorded',
    generation: {
      model: 'claude-opus-5-5',
      effort: 'medium',
      inputTokens: 1100,
      outputTokens: 180,
    },
    retrieved: [{ label: 'E1', kind: 'key_record', sourceId: 'kr-1', score: 0.82, pinned: false }],
    ...overrides,
  };
}

function run(overrides: Json = {}): Json {
  return {
    id: RUN_ID,
    kind: 'prep',
    status: 'done',
    error: '',
    agenda: { title: 'Data center moratorium', description: 'A 12-month pause on permits.' },
    answers: [answer()],
    failures: [],
    voteRules: { bodySize: 13, majorityThreshold: 7, quorum: 7 },
    attendance: null,
    analysis: null,
    createdAt: '2026-12-01T15:04:05.123456+00:00',
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

function respond(status: number, body: unknown): void {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

function without(object: Json, keys: readonly string[]): Json {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}

function sentRequest(): { url: string; method: string | undefined; body: unknown } {
  const [input, init] = fetchMock.mock.calls[0] ?? [];
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  return { url: url ?? '', method: init?.method, body };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reading a simulation run', () => {
  it('accepts a complete answer with its citations, checks and token use', async () => {
    respond(200, run());
    const result = await getSimulation(RUN_ID);
    expect(result.answers[0]?.citations[0]?.sourceUrl).toBe('https://example.gov/minutes.pdf');
    expect(result.answers[0]?.generation?.inputTokens).toBe(1100);
    expect(sentRequest()).toMatchObject({ url: `/api/simulations/${RUN_ID}`, method: 'GET' });
  });

  it('accepts an older run that predates the optional fields and its kind', async () => {
    const oldAnswer = without(answer(), [
      'checks',
      'district',
      'basis',
      'dataGaps',
      'snapshot',
      'generation',
      'retrieved',
    ]);
    respond(200, without(run({ answers: [oldAnswer], voteRules: null }), ['kind']));
    const result = await getSimulation(RUN_ID);
    expect(result.answers).toHaveLength(1);
    expect(result.kind).toBeUndefined();
  });

  it('accepts an Abstain stance and a session analysis that names abstentions', async () => {
    const base = serverAnalysis();
    const analysis = {
      ...base,
      whip: { ...base.whip, groups: { ...base.whip.groups, abstaining: [MEMBER_ID] } },
      tally: { ...base.tally, Abstain: 1 },
      abstentions: { members: [MEMBER_ID], rule: 'pending' },
    };
    respond(200, run({ kind: 'session', answers: [answer({ stance: 'Abstain' })], analysis }));
    const result = await getSimulation(RUN_ID);
    expect(result.answers[0]?.stance).toBe('Abstain');
    expect(result.analysis?.abstentions).toEqual({ members: [MEMBER_ID], rule: 'pending' });
    expect(result.analysis?.whip.groups.abstaining).toEqual([MEMBER_ID]);
    expect(result.analysis?.tally.Abstain).toBe(1);
  });

  it('reads a session saved before abstentions as having none', async () => {
    const base = serverAnalysis();
    const groups = without(base.whip.groups, ['abstaining']);
    const analysis = without(
      { ...base, whip: { ...base.whip, groups }, tally: without(base.tally, ['Abstain']) },
      ['abstentions'],
    );
    respond(200, run({ kind: 'session', analysis }));
    const result = await getSimulation(RUN_ID);
    expect(result.analysis?.abstentions).toEqual({ members: [], rule: 'pending' });
    expect(result.analysis?.whip.groups.abstaining).toEqual([]);
    expect(result.analysis?.tally.Abstain).toBe(0);
  });

  it('accepts a failed run with its saved reason and no answers', async () => {
    respond(200, run({ status: 'failed', error: 'Claude took too long to answer.', answers: [] }));
    const result = await getSimulation(RUN_ID);
    expect(result.status).toBe('failed');
    expect(result.error).toBe('Claude took too long to answer.');
  });

  it('drops fields the page does not know about instead of failing', async () => {
    respond(200, run({ answers: [answer({ futureField: 'x' })], futureRunField: 1 }));
    const result = await getSimulation(RUN_ID);
    expect(result.answers[0]).not.toHaveProperty('futureField');
    expect(result).not.toHaveProperty('futureRunField');
  });

  it.each([
    ['an unknown stance', run({ answers: [answer({ stance: 'Maybe' })] })],
    ['an unknown confidence', run({ answers: [answer({ confidence: 'Very High' })] })],
    [
      'a citation of an unknown kind',
      run({
        answers: [
          answer({
            citations: [
              { label: 'E1', kind: 'rumour', text: 't', sourceName: 's', sourceUrl: 'https://x' },
            ],
          }),
        ],
      }),
    ],
    [
      'a citation without its source link field',
      run({
        answers: [
          answer({ citations: [{ label: 'E1', kind: 'quote', text: 't', sourceName: 's' }] }),
        ],
      }),
    ],
    ['a member id that is not a UUID', run({ answers: [answer({ memberId: 'dana-data' })] })],
    ['a version number of zero', run({ answers: [answer({ versionNo: 0 })] })],
    [
      'negative token counts',
      run({
        answers: [
          answer({
            generation: { model: 'm', effort: 'medium', inputTokens: -1, outputTokens: 0 },
          }),
        ],
      }),
    ],
    ['an unknown run status', run({ status: 'queued' })],
    ['a timestamp without a time zone', run({ createdAt: '2026-12-01T15:04:05' })],
  ])('rejects a run with %s', async (_name, payload) => {
    respond(200, payload);
    await expect(getSimulation(RUN_ID)).rejects.toBeInstanceOf(ResponseContractError);
  });

  it('puts the run id in the address safely', async () => {
    respond(200, run());
    await getSimulation('a/b?c');
    expect(sentRequest().url).toBe('/api/simulations/a%2Fb%3Fc');
  });
});

describe('error responses', () => {
  it('keeps the server’s code, message and run id for a failed simulation', async () => {
    respond(502, {
      error: 'The AI service returned an error (HTTP 400).',
      code: 'simulation_failed',
      details: { runId: RUN_ID },
    });
    const error: unknown = await runSimulation({ title: 'T', description: 'D' }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 502,
      code: 'simulation_failed',
      message: 'The AI service returned an error (HTTP 400).',
      details: { runId: RUN_ID },
    });
  });

  it('leaves an unknown error code unset rather than trusting it', async () => {
    respond(503, { error: 'Something new', code: 'brand_new_code' });
    const error: unknown = await runSimulation({ title: 'T', description: 'D' }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ status: 503, code: undefined });
  });
});

describe('starting a simulation', () => {
  it('sends only the agenda when no members are named', async () => {
    respond(200, run());
    await runSimulation({ title: 'T', description: 'D' });
    expect(sentRequest()).toEqual({
      url: '/api/simulations',
      method: 'POST',
      body: { agenda: { title: 'T', description: 'D' } },
    });
  });

  it('sends the chosen members', async () => {
    respond(200, run());
    await runSimulation({ title: 'T', description: 'D' }, ['dana-data']);
    expect(sentRequest().body).toEqual({
      agenda: { title: 'T', description: 'D' },
      members: ['dana-data'],
    });
  });

  it('sends the present members, attendance and action rule for a session', async () => {
    respond(
      200,
      run({ kind: 'session', attendance: { [MEMBER_ID]: 'recused' }, analysis: serverAnalysis() }),
    );
    const outcome = await runSession(
      { title: 'T', description: 'D' },
      { present: ['dana-data'], attendance: { 'eli-e': 'absent' }, actionRule: 'ordinary' },
    );
    expect(outcome.state).toBe('done');
    if (outcome.state === 'done') expect(outcome.run.analysis.outcome).toBe('short');
    expect(sentRequest().body).toEqual({
      agenda: { title: 'T', description: 'D' },
      attendance: { 'eli-e': 'absent' },
      actionRule: 'ordinary',
      members: ['dana-data'],
    });
  });

  it('refuses a session run that came back without its vote analysis', async () => {
    respond(200, run({ kind: 'session', attendance: {}, analysis: null }));
    await expect(
      runSession(
        { title: 'T', description: 'D' },
        { present: [], attendance: {}, actionRule: 'ordinary' },
      ),
    ).rejects.toThrow('A session run came back without its vote analysis');
  });

  it('keeps a partial session run with its failed members, uncounted', async () => {
    const failure = {
      memberId: MEMBER_ID,
      memberName: 'Eli Else',
      memberSlug: 'eli-else',
      versionNo: 2,
      code: 'ai_timeout',
      error: 'Claude took too long to answer.',
    };
    respond(
      200,
      run({
        kind: 'session',
        status: 'partial',
        error: '1 of 2 members have no answer.',
        failures: [failure],
        attendance: {},
        analysis: null,
      }),
    );
    const outcome = await runSession(
      { title: 'T', description: 'D' },
      { present: ['dana-data', 'eli-else'], attendance: {}, actionRule: 'ordinary' },
    );
    expect(outcome.state).toBe('partial');
    expect(outcome.run.failures).toEqual([failure]);
  });

  it('keeps a partial run that names no failed member: every member answered, the count is pending', async () => {
    respond(
      200,
      run({ kind: 'session', status: 'partial', failures: [], attendance: {}, analysis: null }),
    );
    const outcome = await runSession(
      { title: 'T', description: 'D' },
      { present: [], attendance: {}, actionRule: 'ordinary' },
    );
    expect(outcome.state).toBe('partial');
    expect(outcome.run.failures).toEqual([]);
  });

  it('rejects a failure with an unknown reason code', async () => {
    respond(
      200,
      run({
        status: 'partial',
        failures: [
          {
            memberId: MEMBER_ID,
            memberName: 'Eli Else',
            memberSlug: 'eli-else',
            versionNo: 2,
            code: 'gremlins',
            error: 'x',
          },
        ],
      }),
    );
    await expect(getSimulation(RUN_ID)).rejects.toBeInstanceOf(ResponseContractError);
  });

  it('retries only through the run’s own retry address', async () => {
    respond(200, run({ kind: 'session', attendance: {}, analysis: serverAnalysis() }));
    const outcome = await retrySession('a/b');
    expect(outcome.state).toBe('done');
    expect(sentRequest()).toEqual({
      url: '/api/simulations/a%2Fb/retry',
      method: 'POST',
      body: undefined,
    });
  });
});

describe('listing runs', () => {
  it('builds the query from the filters given', async () => {
    respond(200, { results: [], next: null });
    await listSimulations({ kind: 'prep', member: 'dana-data', limit: 20, before: 'cursor-1' });
    expect(sentRequest().url).toBe(
      '/api/simulations?kind=prep&member=dana-data&limit=20&before=cursor-1',
    );
  });

  it('uses the plain address with no filters', async () => {
    respond(200, { results: [], next: null });
    await listSimulations({});
    expect(sentRequest().url).toBe('/api/simulations');
  });

  it('rejects an empty next-page cursor', async () => {
    respond(200, { results: [], next: '' });
    await expect(listSimulations({})).rejects.toBeInstanceOf(ResponseContractError);
  });
});

describe('comparing with the real vote', () => {
  const threshold = serverAnalysis().threshold;

  function comparison(accuracy: number | null): Json {
    return {
      rule: { id: 'ordinary', label: 'Ordinary ordinance or resolution' },
      members: [{ memberId: MEMBER_ID, predicted: 'yes', actual: 'yes', result: 'match' }],
      summary: { called: 1, matched: 1, missed: 0, noCall: 0, attendanceChanged: 0, accuracy },
      predicted: { yes: 1, no: 0, undecided: 0, outcome: 'passes' },
      actual: {
        yes: 1,
        no: 0,
        abstain: 0,
        absent: 0,
        recused: 0,
        present: 1,
        threshold,
        outcome: 'passes',
      },
      outcomeMatched: true,
    };
  }

  it('accepts a comparison and sends the recorded votes', async () => {
    respond(200, comparison(1));
    const result = await compareSession(RUN_ID, { [MEMBER_ID]: 'yes' });
    expect(result.summary.accuracy).toBe(1);
    expect(sentRequest()).toEqual({
      url: `/api/simulations/${RUN_ID}/comparison`,
      method: 'POST',
      body: { votes: { [MEMBER_ID]: 'yes' } },
    });
  });

  it('reads a comparison without a projected abstain count as none', async () => {
    respond(200, comparison(1));
    const result = await compareSession(RUN_ID, {});
    expect(result.predicted.abstain).toBe(0);
  });

  it('accepts a member predicted to abstain and the projected abstain count', async () => {
    const body = comparison(null);
    respond(200, {
      ...body,
      members: [{ memberId: MEMBER_ID, predicted: 'abstain', actual: 'no', result: 'no_call' }],
      predicted: { yes: 0, no: 0, abstain: 1, undecided: 0, outcome: 'fails' },
    });
    const result = await compareSession(RUN_ID, {});
    expect(result.members[0]?.predicted).toBe('abstain');
    expect(result.predicted.abstain).toBe(1);
  });

  it('accepts no accuracy when nothing was called', async () => {
    respond(200, comparison(null));
    const result = await compareSession(RUN_ID, {});
    expect(result.summary.accuracy).toBeNull();
  });

  it('rejects an accuracy above 100%', async () => {
    respond(200, comparison(1.5));
    await expect(compareSession(RUN_ID, {})).rejects.toBeInstanceOf(ResponseContractError);
  });
});
