import { CATEGORY_LABELS } from '@/data/agenda';
import { reportFileName } from '@/features/session/report/session-report';
import type { SimulationAnswer } from '@/features/simulation/simulation-api';
import type { Ask } from '@/types/simulation';
import { MAX_DATA_GAPS, type PrepBrief } from '../prep-brief';

export const PREP_DISCLAIMER =
  'Rehearsal, not prediction. Digital-twin outputs are public-record hypotheses for preparation. Verify citations, account for missing context, and speak with council members directly before making decisions.';

export interface PrepReport {
  generatedAt: Date;
  councilName: string;
  answer: SimulationAnswer;
  category: string;
  ask: Ask;
  pitch: string;
  dataGaps: string[];
  disclaimer: string;
}

export function buildPrepReport(
  brief: PrepBrief,
  councilName: string,
  generatedAt: Date,
): PrepReport {
  return {
    generatedAt,
    councilName,
    answer: brief.answer,
    category: CATEGORY_LABELS[brief.values.category],
    ask: brief.values.ask,
    pitch: brief.values.pitch.trim(),
    dataGaps: (brief.answer.dataGaps ?? []).slice(0, MAX_DATA_GAPS),
    disclaimer: PREP_DISCLAIMER,
  };
}

export function prepReportFileName(report: Pick<PrepReport, 'answer' | 'generatedAt'>): string {
  return reportFileName({
    title: `prep ${report.answer.memberName}`,
    generatedAt: report.generatedAt,
  });
}
