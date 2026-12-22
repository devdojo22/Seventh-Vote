import type { ServerSessionAnalysis, SimulationKind } from '@/features/simulation/simulation-api';

export function kindLabel(kind: SimulationKind | null | undefined): string {
  if (kind === 'session') return 'Council session';
  if (kind === 'prep') return '1-on-1 Prep';
  return 'Not recorded';
}

const OUTCOME_LABELS: Record<ServerSessionAnalysis['outcome'], string> = {
  met: 'Threshold met',
  short: 'Short of the threshold',
  consent: 'Consent item',
  unreachable: 'Threshold can’t be reached',
  no_quorum: 'No quorum',
};

/** One line for a saved session's result, from the analysis the server saved with the run. */
export function savedOutcome(analysis: ServerSessionAnalysis): string {
  const { outcome, goalCount, target, direction, rule } = analysis;
  const label = OUTCOME_LABELS[outcome];
  if (outcome === 'consent' || outcome === 'no_quorum' || outcome === 'unreachable') {
    return `${label} · ${rule.label}`;
  }
  const side = direction === 'support' ? 'leaning yes' : 'leaning to oppose';
  return `${label} · ${String(goalCount)} ${side} of ${String(target)} needed · ${rule.label}`;
}
