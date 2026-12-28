export const REVIEW_STATUSES = ['draft', 'in_review', 'approved'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const SIMULATION_BASES = ['approved', 'unreviewed'] as const;
export type SimulationBasis = (typeof SIMULATION_BASES)[number];

export const ARCHIVE_ACTIONS = ['archived', 'restored'] as const;
export type ArchiveAction = (typeof ARCHIVE_ACTIONS)[number];

export const STANCE_LABELS = [
  'support',
  'lean_support',
  'neutral',
  'lean_oppose',
  'oppose',
  'unknown',
] as const;
export type StanceLabelValue = (typeof STANCE_LABELS)[number];

export const RECORD_TYPES = [
  'vote',
  'procedural_vote',
  'statement',
  'sponsorship',
  'committee_action',
  'other',
] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

export const RECORD_OUTCOMES = ['yes', 'no', 'abstain', 'support_signal', 'none'] as const;
export type RecordOutcome = (typeof RECORD_OUTCOMES)[number];

export const DATE_PRECISIONS = ['day', 'month', 'year', 'unknown'] as const;
export type DatePrecision = (typeof DATE_PRECISIONS)[number];

export const DOSSIER_LIMITS = {
  name: 200,
  initials: 10,
  district: 100,
  tookOffice: 200,
  shortLabel: 200,
  year: 50,
  sourceName: 300,
  sourceUrl: 2000,
  recordTitle: 1000,
  context: 1000,
  dateText: 100,
  longText: 10_000,
  paragraph: 5_000,
  itemText: 2_000,
  changeNote: 500,
  keyRecords: 100,
  quotes: 50,
  list: 30,
} as const;

export const EVIDENCE_KINDS = [
  'issue_position',
  'key_record',
  'quote',
  'mayor_alignment',
  'voice_example',
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
