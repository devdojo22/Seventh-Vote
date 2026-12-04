import { CATEGORY_LABELS } from '@/data/agenda';
import { FISCAL_OPTIONS, IMPACT_OPTIONS, PRIORITY_OPTIONS } from '@/data/form-options';
import { optionLabel } from '@/lib/options';
import type { SimulationAnswer, SimulationCitation } from '@/features/simulation/simulation-api';
import { movabilityOf } from '@/features/session/session-analysis';
import { resultNotices, type ResultNotice } from '@/features/session/results/result-notices';
import {
  outcomeHeadline,
  outcomeText,
  outreachNote,
  pivotalCopy,
  pivotalFootnote,
  projectedOutcome,
  type ProjectedOutcome,
} from '@/lib/simulation/session-summary';
import type { CouncilConfig } from '@/types/council';
import type {
  AttendanceStatus,
  SessionAnalysis,
  SessionInput,
  StanceLabel,
  TallySegment,
  WhipGroup,
} from '@/types/simulation';
import {
  showsFlipPath,
  whipCopy,
  whipFootnote,
  whipGroups,
  whipStats,
  type WhipStat,
} from '../whip-summary';

export const REPORT_DISCLAIMER =
  'Hypothesis, not prediction. Each member’s read is simulated by AI from the evidence in their dossier. Verify citations and speak with council members directly.';

const NOT_ENTERED = 'Not entered';

export interface ReportMember {
  name: string;
  district: string;
  participation: AttendanceStatus;
  unreviewed: boolean;
  noDirectEvidence: boolean;
  answer: SimulationAnswer | null;
}

export interface ReportPivotalMember {
  name: string;
  district: string;
  stance: StanceLabel;
  priority: number;
  lever: string | null;
  movable: boolean;
}

export interface ReportOutreach {
  name: string;
  stance: StanceLabel;
  priority: number;
  levers: string[];
  avoid: string | null;
  citations: SimulationCitation[];
}

export interface ReportWhip {
  title: string;
  desc: string;
  tone: 'positive' | 'negative';
  likely: number;
  target: number;
  stats: WhipStat[];
  groups: {
    key: WhipGroup;
    label: string;
    stance: StanceLabel | null;
    names: string[];
    countsTowardGoal: boolean;
  }[];
  flipPath: { needed: number; members: ReportPivotalMember[] } | null;
  footnote: string;
}

export interface SessionReport {
  generatedAt: Date;
  councilName: string;
  title: string;
  description: string;
  meta: string;
  tags: string[];
  details: { label: string; value: string }[];
  projected: ProjectedOutcome;
  attendance: { present: number; absent: number; recused: number };
  outcome: {
    headline: string;
    detail: string | null;
    tone: 'positive' | 'negative' | 'attention' | 'neutral';
  };
  threshold: { label: string; note: string };
  notices: ResultNotice[];
  consent: boolean;
  tally: TallySegment[];
  pivotal: {
    title: string;
    desc: string;
    action: string;
    members: ReportPivotalMember[];
    footnote: string;
  } | null;
  whip: ReportWhip | null;
  objectors: { name: string; stance: StanceLabel; concern: string | null }[];
  outreach: { note: string; members: ReportOutreach[] };
  members: ReportMember[];
  disclaimer: string;
}

function details(input: SessionInput, ruleLabel: string): SessionReport['details'] {
  const impact = optionLabel(IMPACT_OPTIONS, input.impact);
  return [
    { label: 'Category', value: CATEGORY_LABELS[input.category] },
    { label: 'Action type', value: ruleLabel },
    { label: 'The ask', value: input.ask },
    { label: 'Committee referral', value: input.committee || NOT_ENTERED },
    { label: 'Committee chair', value: input.committeeChair || NOT_ENTERED },
    { label: 'Fiscal impact', value: optionLabel(FISCAL_OPTIONS, input.fiscal) },
    { label: 'Mayor’s priority', value: optionLabel(PRIORITY_OPTIONS, input.priority) },
    {
      label: 'District impact',
      value: input.impact === 'specific' ? `${impact}: ${input.districts.join(', ')}` : impact,
    },
  ];
}

function whipSection(analysis: SessionAnalysis): ReportWhip {
  const { whip } = analysis;
  const { title, desc } = whipCopy(analysis);
  return {
    title,
    desc,
    tone: whip.status === 'secured' || whip.status === 'likely' ? 'positive' : 'negative',
    likely: whip.likely,
    target: whip.target,
    stats: whipStats(analysis),
    groups: whipGroups(analysis).map(({ key, label, stance, rows, countsTowardGoal }) => ({
      key,
      label,
      stance,
      names: rows.map((r) =>
        r.participation === 'present' ? r.member.name : `${r.member.name} (${r.participation})`,
      ),
      countsTowardGoal,
    })),
    flipPath: showsFlipPath(analysis)
      ? {
          needed: whip.needed,
          members: whip.flipPath.map((row) => ({
            name: row.member.name,
            district: row.member.district,
            stance: row.stance,
            priority: movabilityOf(analysis, row),
            lever: row.answer.levers[0] ?? null,
            movable: !row.stance.startsWith('Strong'),
          })),
        }
      : null,
    footnote: whipFootnote(analysis),
  };
}

export function buildSessionReport(
  analysis: SessionAnalysis,
  input: SessionInput,
  config: CouncilConfig,
  generatedAt: Date,
): SessionReport {
  const { rows, rule, threshold, outcome } = analysis;
  const consent = outcome === 'consent';
  const count = (status: AttendanceStatus) => rows.filter((r) => r.participation === status).length;
  const present = count('present');
  const gapIds = new Set(analysis.evidenceGap.members.map((gap) => gap.member.id));

  const pivotal = consent
    ? null
    : (() => {
        const { title, desc, action } = pivotalCopy(analysis);
        return {
          title,
          desc,
          action,
          members: analysis.pivot.candidates.map(({ row, priority }) => ({
            name: row.member.name,
            district: row.member.district,
            stance: row.stance,
            priority,
            lever: row.answer.levers[0] ?? null,
            movable: !row.stance.startsWith('Strong'),
          })),
          footnote: pivotalFootnote(analysis),
        };
      })();

  return {
    generatedAt,
    councilName: config.councilName,
    title: input.title,
    description: input.desc,
    meta: `${CATEGORY_LABELS[input.category]} · ${rule.label} · ${input.ask}`,
    tags: [
      `Committee: ${input.committee || NOT_ENTERED}`,
      `Chair: ${input.committeeChair || 'Chair not entered'}`,
      `${String(present)} present · ${String(rows.length - present)} not voting`,
    ],
    details: details(input, rule.label),
    projected: projectedOutcome(analysis),
    attendance: { present, absent: count('absent'), recused: count('recused') },
    outcome: consent
      ? { headline: 'Consent item', detail: config.procedure.consentNote, tone: 'neutral' }
      : {
          headline: outcomeHeadline(analysis),
          detail:
            outcome === 'unreachable' || outcome === 'no_quorum' ? null : outcomeText(analysis),
          tone:
            outcome === 'unreachable' || outcome === 'no_quorum'
              ? 'negative'
              : analysis.evidenceGap.decisive
                ? 'attention'
                : outcome === 'met'
                  ? 'positive'
                  : 'negative',
        },
    threshold: { label: threshold.label, note: threshold.note },
    notices: resultNotices(analysis, config.procedure.oneShotStakes),
    consent,
    tally: analysis.tally,
    pivotal,
    whip: consent ? null : whipSection(analysis),
    objectors: analysis.consentObjectors.map((row) => ({
      name: row.member.name,
      stance: row.stance,
      concern: row.answer.concerns[0] ?? null,
    })),
    outreach: {
      note: outreachNote(analysis),
      members: analysis.lobby.map((row) => ({
        name: row.member.name,
        stance: row.stance,
        priority: movabilityOf(analysis, row),
        levers: row.answer.levers,
        avoid: row.answer.concerns[0] ?? null,
        citations: row.answer.citations,
      })),
    },
    members: rows.map((row) => ({
      name: row.member.name,
      district: row.member.district,
      participation: row.participation,
      unreviewed: row.member.basis === 'unreviewed',
      noDirectEvidence: gapIds.has(row.member.id),
      answer: row.answer,
    })),
    disclaimer: REPORT_DISCLAIMER,
  };
}

export function reportFileName(report: Pick<SessionReport, 'title' | 'generatedAt'>): string {
  const slug = report.title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  const day = [
    report.generatedAt.getFullYear(),
    String(report.generatedAt.getMonth() + 1).padStart(2, '0'),
    String(report.generatedAt.getDate()).padStart(2, '0'),
  ].join('-');
  return `seventh-vote-${slug || 'session'}-${day}.pdf`;
}
