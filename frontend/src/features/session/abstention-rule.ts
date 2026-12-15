import type { SessionAnalysis } from '@/types/simulation';

/** The server's rule for predicted abstentions (ABSTENTION_RULE in services/api/simulation/voting.py), M6 option A:
 * present and not a yes vote. */
export const ABSTENTION_RULE_PRESENT = 'present';

type AbstentionContext = Pick<SessionAnalysis, 'abstentions' | 'direction' | 'threshold'>;

/** Whether the server counted this session's predicted abstentions toward the block: only when blocking, and not on a
 * consent item, where only an objection counts. Runs saved before M6 carry the rule "pending" and counted
 * abstaining members like undecided ones throughout. The count itself is the server's: this only labels it. */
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

/** One sentence on how this session counted its predicted abstentions. */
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
