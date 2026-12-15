import { z } from 'zod';
import { withAccessToken } from '@/features/auth/auth-session';
import { apiRequest, ResponseContractError } from '@/lib/api/http';
import { SIMULATION_BASES } from '@/types/dossier';
import {
  ABSTAIN,
  ACTUAL_VOTES,
  COMPARISON_RESULTS,
  CONFIDENCES,
  DISTRICT_IMPACTS,
  EVIDENCE_PIECE_KINDS,
  FISCAL_IMPACTS,
  ITEM_OUTCOMES,
  MEMBER_FAILURE_CODES,
  PREDICTED_VOTES,
  SESSION_OUTCOMES,
  SIMULATION_RUN_STATUSES,
  STANCE_LABELS,
  WHIP_GROUPS,
  WHIP_STATUSES,
  type ActualVote,
  type Ask,
  type CategoryId,
  type StanceLabel,
  type WhipGroup,
} from '@/types/simulation';

const timestamp = z.iso.datetime({ offset: true });
const textList = z.array(z.string());

const citationSchema = z.object({
  label: z.string(),
  kind: z.enum(EVIDENCE_PIECE_KINDS),
  text: z.string(),
  sourceName: z.string(),
  sourceUrl: z.string(),
});
export type SimulationCitation = z.infer<typeof citationSchema>;

export const SNAPSHOT_SOURCES = ['recorded', 'reconstructed', 'not_recorded'] as const;
export type SnapshotSource = (typeof SNAPSHOT_SOURCES)[number];

export const SIMULATION_KINDS = ['prep', 'session'] as const;
export type SimulationKind = (typeof SIMULATION_KINDS)[number];

const retrievedSchema = z.object({
  label: z.string(),
  kind: z.enum(EVIDENCE_PIECE_KINDS),
  sourceId: z.string(),
  score: z.number(),
  pinned: z.boolean(),
});

const generationSchema = z.object({
  model: z.string(),
  effort: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

const checkSchema = z.object({
  code: z.string(),
  message: z.string(),
});
export type SimulationCheck = z.infer<typeof checkSchema>;

const answerSchema = z.object({
  memberId: z.guid(),
  memberName: z.string(),
  memberSlug: z.string(),
  dossierVersionId: z.guid(),
  versionNo: z.number().int().positive(),
  stance: z.enum(STANCE_LABELS),
  confidence: z.enum(CONFIDENCES),
  answer: z.string(),
  reasoning: z.string(),
  concerns: textList,
  levers: textList,
  questions: textList,
  citations: z.array(citationSchema),
  checks: z.array(checkSchema).optional(),
  district: z.string().optional(),
  basis: z.enum(SIMULATION_BASES).optional(),
  dataGaps: z.array(z.string()).optional(),
  snapshot: z.enum(SNAPSHOT_SOURCES).optional(),
  generation: generationSchema.optional(),
  retrieved: z.array(retrievedSchema).optional(),
});
export type SimulationAnswer = z.infer<typeof answerSchema>;

export function answerMemberId(answer: SimulationAnswer): string {
  return answer.memberSlug || answer.memberId;
}

const agendaContextSchema = z.object({
  actionType: z.string().optional(),
  fiscalImpact: z.enum(FISCAL_IMPACTS).optional(),
  mayorPriority: z.boolean().optional(),
  districtImpact: z.enum(DISTRICT_IMPACTS).optional(),
  districts: z.array(z.string()).optional(),
  committee: z.string().optional(),
  committeeChair: z.string().optional(),
});
export type SimulationAgendaContext = z.infer<typeof agendaContextSchema>;

const agendaSchema = z.looseObject({
  title: z.string(),
  description: z.string(),
  category: z.string().optional(),
  categoryId: z.string().optional(),
  ask: z.string().optional(),
  context: agendaContextSchema.optional(),
});

const voteRulesSchema = z.object({
  bodySize: z.number().int().positive(),
  majorityThreshold: z.number().int().positive(),
  quorum: z.number().int().positive(),
});

const count = z.number().int().nonnegative();
const memberIds = z.array(z.string());

const thresholdSchema = z.object({
  ruleId: z.string(),
  basis: z.enum(['full', 'present', 'consent']),
  verified: z.boolean(),
  needed: count,
  denominator: count,
  reachable: z.boolean(),
  label: z.string(),
  note: z.string(),
  abstentions: count,
});

const whipSchema = z.object({
  target: count,
  secured: count,
  likely: count,
  structural: count,
  needed: count,
  cushion: count,
  status: z.enum(WHIP_STATUSES),
  groups: z.object(
    Object.fromEntries(
      WHIP_GROUPS.map((group) => [
        group,
        group === 'abstaining' ? memberIds.default([]) : memberIds,
      ]),
    ) as Record<WhipGroup, typeof memberIds>,
  ),
  flipPath: memberIds,
});

const analysisSchema = z.object({
  rule: z.object({ id: z.string(), label: z.string() }),
  direction: z.enum(['support', 'oppose']),
  threshold: thresholdSchema,
  target: count,
  goalCount: count,
  whip: whipSchema,
  outcome: z.enum(SESSION_OUTCOMES),
  quorum: z.object({ required: count, present: count, met: z.boolean() }).nullable(),
  present: count,
  notVoting: count,
  tally: z.object({
    ...Object.fromEntries(
      STANCE_LABELS.map((label) => [label, label === ABSTAIN ? count.default(0) : count]),
    ),
    notVoting: count,
  } as Record<StanceLabel | 'notVoting', typeof count>),
  breakdown: z.object({ solid: count, persuadable: count, counter: count }),
  pivotal: z.object({
    mode: z.enum(['reach', 'hold', 'none']),
    candidates: z.array(z.object({ memberId: z.string(), priority: count })),
  }),
  outreach: memberIds,
  consentObjectors: memberIds,
  movability: z.record(z.string(), count),
  evidenceGap: z.object({ members: memberIds, decisive: z.boolean() }),
  abstentions: z
    .object({ members: memberIds, rule: z.string() })
    .default({ members: [], rule: 'pending' }),
  order: memberIds,
});
export type ServerSessionAnalysis = z.infer<typeof analysisSchema>;

const failureSchema = z.object({
  memberId: z.guid(),
  memberName: z.string(),
  memberSlug: z.string(),
  versionNo: z.number().int().positive(),
  code: z.enum(MEMBER_FAILURE_CODES),
  error: z.string(),
});
export type SimulationFailure = z.infer<typeof failureSchema>;

const runSchema = z.object({
  id: z.guid(),
  // Null when the run predates it and its kind can't be told for certain.
  kind: z.enum(SIMULATION_KINDS).nullable().optional(),
  status: z.enum(SIMULATION_RUN_STATUSES),
  error: z.string(),
  agenda: agendaSchema,
  answers: z.array(answerSchema),
  failures: z.array(failureSchema),
  voteRules: voteRulesSchema.nullable(),
  attendance: z.record(z.string(), z.enum(['absent', 'recused'])).nullable(),
  analysis: analysisSchema.nullable(),
  createdAt: timestamp,
});
export type SimulationRun = z.infer<typeof runSchema>;

const runSummarySchema = z.object({
  id: z.guid(),
  kind: z.enum(SIMULATION_KINDS).nullable(),
  kindRecorded: z.boolean(),
  createdAt: timestamp,
  title: z.string(),
  memberCount: z.number().int().nonnegative(),
  member: z
    .object({
      memberId: z.guid(),
      memberName: z.string(),
      memberSlug: z.string(),
      versionNo: z.number().int().positive(),
      stance: z.enum(STANCE_LABELS),
      confidence: z.enum(CONFIDENCES),
    })
    .nullable(),
});
export type SimulationRunSummary = z.infer<typeof runSummarySchema>;

const runListSchema = z.object({
  results: z.array(runSummarySchema),
  next: z.string().min(1).nullable(),
});
export type SimulationRunList = z.infer<typeof runListSchema>;

export const AGENDA_LIMITS = {
  title: 500,
  description: 20000,
  committee: 300,
} as const;

export interface SimulationAgenda {
  title: string;
  description: string;
  category?: string;
  categoryId?: CategoryId;
  ask?: Ask;
  context?: SimulationAgendaContext;
}

export type MemberSlugs = readonly [string, ...string[]];

interface RequestOptions {
  signal?: AbortSignal;
}

const SIMULATIONS = '/api/simulations';

export function runSimulation(
  agenda: SimulationAgenda,
  members?: MemberSlugs,
  { signal }: RequestOptions = {},
): Promise<SimulationRun> {
  return withAccessToken((bearer) =>
    apiRequest(SIMULATIONS, {
      method: 'POST',
      bearer,
      body: members ? { agenda, members } : { agenda },
      schema: runSchema,
      signal,
    }),
  );
}

export interface RunListQuery {
  kind?: SimulationKind;
  member?: string;
  limit?: number;
  before?: string;
}

export function listSimulations(
  query: RunListQuery,
  { signal }: RequestOptions = {},
): Promise<SimulationRunList> {
  const params = new URLSearchParams();
  if (query.kind) params.set('kind', query.kind);
  if (query.member) params.set('member', query.member);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.before) params.set('before', query.before);
  const search = params.toString();
  return withAccessToken((bearer) =>
    apiRequest(search ? `${SIMULATIONS}?${search}` : SIMULATIONS, {
      method: 'GET',
      bearer,
      schema: runListSchema,
      signal,
    }),
  );
}

export interface ThresholdQuery {
  actionRule: string;
  present: number;
  recused: number;
}

/** M6: GET /api/simulations/threshold — the threshold a session with this attendance would be counted against,
 * worked out by the server (the Session form's preview). */
export function getThreshold(
  { actionRule, present, recused }: ThresholdQuery,
  { signal }: RequestOptions = {},
): Promise<z.infer<typeof thresholdSchema>> {
  const params = new URLSearchParams({
    actionRule,
    present: String(present),
    recused: String(recused),
  });
  return withAccessToken((bearer) =>
    apiRequest(`${SIMULATIONS}/threshold?${params.toString()}`, {
      method: 'GET',
      bearer,
      schema: thresholdSchema,
      signal,
    }),
  );
}

export function getSimulation(
  runId: string,
  { signal }: RequestOptions = {},
): Promise<SimulationRun> {
  return withAccessToken((bearer) =>
    apiRequest(`${SIMULATIONS}/${encodeURIComponent(runId)}`, {
      method: 'GET',
      bearer,
      schema: runSchema,
      signal,
    }),
  );
}

export interface SessionRequest {
  present: readonly string[];
  attendance: Readonly<Record<string, 'absent' | 'recused'>>;
  actionRule: string;
}

export type SessionRun = SimulationRun & {
  attendance: NonNullable<SimulationRun['attendance']>;
  analysis: ServerSessionAnalysis;
};

export type SessionOutcome =
  { state: 'done'; run: SessionRun } | { state: 'partial'; run: SimulationRun };

export function sessionOutcome(run: SimulationRun): SessionOutcome {
  // With no failures, every member answered but the server couldn't count the vote: a retry counts it again.
  if (run.status === 'partial') return { state: 'partial', run };
  if (run.status !== 'done' || !run.analysis || !run.attendance) {
    throw new ResponseContractError('A session run came back without its vote analysis');
  }
  return { state: 'done', run: { ...run, analysis: run.analysis, attendance: run.attendance } };
}

export async function runSession(
  agenda: SimulationAgenda,
  { present, attendance, actionRule }: SessionRequest,
  { signal }: RequestOptions = {},
): Promise<SessionOutcome> {
  const run = await withAccessToken((bearer) =>
    apiRequest(SIMULATIONS, {
      method: 'POST',
      bearer,
      body: { agenda, attendance, actionRule, members: present },
      schema: runSchema,
      signal,
    }),
  );
  return sessionOutcome(run);
}


export async function retrySession(
  runId: string,
  { signal }: RequestOptions = {},
): Promise<SessionOutcome> {
  const run = await withAccessToken((bearer) =>
    apiRequest(`${SIMULATIONS}/${encodeURIComponent(runId)}/retry`, {
      method: 'POST',
      bearer,
      schema: runSchema,
      signal,
    }),
  );
  return sessionOutcome(run);
}

const comparisonSchema = z.object({
  rule: z.object({ id: z.string(), label: z.string() }),
  members: z.array(
    z.object({
      memberId: z.string(),
      predicted: z.enum(PREDICTED_VOTES),
      actual: z.enum(ACTUAL_VOTES),
      result: z.enum(COMPARISON_RESULTS),
    }),
  ),
  summary: z.object({
    called: count,
    matched: count,
    missed: count,
    noCall: count,
    attendanceChanged: count,
    accuracy: z.number().min(0).max(1).nullable(),
  }),
  predicted: z.object({
    yes: count,
    no: count,
    abstain: count.default(0),
    undecided: count,
    outcome: z.enum(ITEM_OUTCOMES),
  }),
  actual: z.object({
    ...(Object.fromEntries(ACTUAL_VOTES.map((vote) => [vote, count])) as Record<
      ActualVote,
      typeof count
    >),
    present: count,
    threshold: thresholdSchema,
    outcome: z.enum(ITEM_OUTCOMES),
  }),
  outcomeMatched: z.boolean(),
});
export type ServerComparison = z.infer<typeof comparisonSchema>;

export function compareSession(
  runId: string,
  votes: Readonly<Record<string, ActualVote>>,
  { signal }: RequestOptions = {},
): Promise<ServerComparison> {
  return withAccessToken((bearer) =>
    apiRequest(`${SIMULATIONS}/${encodeURIComponent(runId)}/comparison`, {
      method: 'POST',
      bearer,
      body: { votes },
      schema: comparisonSchema,
      signal,
    }),
  );
}
