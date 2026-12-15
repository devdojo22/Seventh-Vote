// M6: a session's threshold is worked out by the server only (GET /api/simulations/threshold for the form's preview,
// the run's analysis afterwards); these helpers only build and describe rules.
import type { ActionRule, Threshold, VoteProcedure } from '@/types/simulation';

export const DEFAULT_PROCEDURE: VoteProcedure = { recusal: 'excluded', tieBreak: 'fails' };

export function fractionOf(count: number, numerator: number, denominator: number): number {
  return Math.max(1, Math.ceil((count * numerator) / denominator));
}

export function unreachableReason(threshold: Threshold, votingCount: number): string {
  if (votingCount === 0) return 'No members present: nothing can be voted on';
  if (threshold.basis === 'full' && !threshold.reachable) {
    return `This rule needs ${threshold.label} seats: it can’t be met`;
  }
  return `This rule needs ${threshold.label}, more than the members able to vote: it can’t be met`;
}

export function thresholdPreviewLine(threshold: Threshold): string {
  return threshold.basis === 'consent'
    ? `${threshold.label} may pull the item. ${threshold.note}`
    : `Threshold: ${threshold.label}. ${threshold.note}`;
}

export function findRule(rules: ActionRule[], id: ActionRule['id']): ActionRule {
  const rule = rules.find((r) => r.id === id);
  if (!rule) throw new Error(`Unknown action rule: ${id}`);
  return rule;
}

export function ruleOrOrdinary(rules: ActionRule[], id: ActionRule['id']): ActionRule {
  return rules.find((r) => r.id === id) ?? findRule(rules, 'ordinary');
}
