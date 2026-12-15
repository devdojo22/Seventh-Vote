import { z } from 'zod';
import { RECORD_OUTCOMES, RECORD_TYPES, SIMULATION_BASES, STANCE_LABELS } from './dossier'; // M4/01

const source = { source_name: z.string(), source_url: z.string() };

// M6: worked out by the API (simulation/voting.py member_facts) and sent with GET /api/council; the frontend only
// shows them. The same values the simulator ranks members with.
export const RECORD_DEPTH_LABELS = ['Strong', 'Moderate', 'Thin'] as const;
export const MAYOR_POSTURES = ['ally', 'independent', 'critic'] as const;
export const recordDepthSchema = z.object({
  label: z.enum(RECORD_DEPTH_LABELS),
  percent: z.number().min(0).max(100),
});
export type RecordDepth = z.infer<typeof recordDepthSchema>;
export type RecordDepthLabel = RecordDepth['label'];
export type MayorPosture = (typeof MAYOR_POSTURES)[number];

const issuePositionSchema = z.object({
  stance: z.string(),
  stance_label: z.enum(STANCE_LABELS).nullable().optional(),
  evidence: z.string(),
  ...source,
});

const keyVoteSchema = z.object({
  id: z.string(),
  date: z.string(),
  item: z.string(),
  position: z.string(),
  date_label: z.string().optional(),
  record_type: z.enum(RECORD_TYPES).optional(),
  outcome: z.enum(RECORD_OUTCOMES).optional(),
  description: z.string().optional(),
  ...source,
});

const notableQuoteSchema = z.object({
  id: z.string(),
  quote: z.string(),
  ...source,
  context: z.string().optional(),
  verbatim: z.boolean().optional(),
});

const mayorAlignmentSchema = z.object({
  relationship: z.string().optional(),
  example: z.string().optional(),
  source_name: z.string().optional(),
  source_url: z.string().optional(),
});

const politicalStyleSchema = z.object({ archetype: z.string(), description: z.string() });

const twinVoiceSchema = z.object({
  style: z.string(),
  example_quote: z.string(),
  example_context: z.string(),
  ...source,
});

export const memberSchema = z.object({
  id: z.string(),
  uuid: z.string(),
  name: z.string(),
  district: z.string(),
  took_office: z.union([z.string(), z.number()]).transform(String),
  leadership_role: z.string(),
  bio: z.string(),
  voting_bloc: z.string(),
  committees: z.record(z.string(), z.string()),
  issue_positions: z.record(z.string(), issuePositionSchema),
  key_votes: z.array(keyVoteSchema),
  notable_quotes: z.array(notableQuoteSchema),
  opposition_triggers: z.array(z.string()),
  persuasion_levers: z.array(z.string()),
  data_gaps: z.array(z.string()),
  mayor_alignment: z.union([z.string(), mayorAlignmentSchema]),
  political_style: z.union([z.string(), politicalStyleSchema]),
  twin_voice: z.union([z.string(), twinVoiceSchema]),
  basis: z.enum(SIMULATION_BASES),
  version_no: z.number().int().positive(),
  record_depth: recordDepthSchema,
  mayor_posture: z.enum(MAYOR_POSTURES),
});

export type Member = z.infer<typeof memberSchema>;
export type MemberId = Member['id'];
export type IssuePosition = z.infer<typeof issuePositionSchema>;
export type KeyVote = z.infer<typeof keyVoteSchema>;
export type MayorAlignment = z.infer<typeof mayorAlignmentSchema>;
export type PoliticalStyle = z.infer<typeof politicalStyleSchema>;
export type TwinVoice = z.infer<typeof twinVoiceSchema>;
