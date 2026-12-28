import type { SessionAnalysis } from '@/types/simulation';

export const ABSTENTION_RULE_PRESENT = 'present';

type AbstentionContext = Pick<SessionAnalysis, 'abstentions' | 'direction' | 'threshold'>;

export function abstentionsCountTowardBlock({
  abstentions,
  direction,
  threshold,
}: AbstentionContext): boolean {
  return (
    abstentions.rule === ABSTENTION_RULE_PRESENT &&
    direction === 'oppose' &&
    threshold.basis !== 'consent'
  );
}

export function abstentionEffect(analysis: AbstentionContext): string {
  if (analysis.abstentions.rule !== ABSTENTION_RULE_PRESENT) {
    return 'This session was counted before the abstention rule was set, so abstaining members were counted like undecided ones: present and not voting yes.';
  }
  if (analysis.threshold.basis === 'consent') {
    return 'An abstention is not an objection, so it doesn’t take the item off consent.';
  }
  return abstentionsCountTowardBlock(analysis)
    ? 'An abstention counts as present and not a yes vote, so it counts toward the block, as a no would.'
    : 'An abstention counts as present and not a yes vote, so it doesn’t help pass the item.';
}
