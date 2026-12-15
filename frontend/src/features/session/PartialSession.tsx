import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { retryableFailures, type PendingSession } from '@/stores/session-store';

interface PartialSessionProps {
  pending: PendingSession;
  onRetry: () => void;
}

function memberCount(count: number): string {
  return `${String(count)} ${count === 1 ? 'member' : 'members'}`;
}

export function PartialSession({ pending, onRetry }: PartialSessionProps) {
  const total = pending.answered + pending.failures.length;
  const creditsOut = pending.failures.some((f) => f.code === 'ai_credits_exhausted');
  const retryable = retryableFailures(pending.failures).length;

  // Every member answered, but the vote couldn't be counted: a retry counts it, asking nobody again.
  if (pending.failures.length === 0) {
    return (
      <Callout title="The vote couldn’t be counted">
        <div className="space-y-3" role="alert">
          <p>
            All {memberCount(pending.answered)} answered and their answers are kept. Retry to count
            the vote; no member is asked again.
          </p>
          <Button variant="secondary" onClick={onRetry}>
            Retry the count
          </Button>
        </div>
      </Callout>
    );
  }

  return (
    <Callout
      title={`${memberCount(pending.failures.length)} of ${String(total)} couldn’t be simulated`}
    >
      <div className="space-y-3" role="alert">
        <p>
          {memberCount(pending.answered)} answered and their answers are kept. The vote is counted
          once every present member has answered.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          {pending.failures.map((failure) => (
            <li key={failure.memberId}>
              <strong className="font-semibold text-navy">{failure.memberName}</strong>:{' '}
              {failure.error}
            </li>
          ))}
        </ul>
        {creditsOut && <p>{pending.message}</p>}
        {retryable > 0 ? (
          <Button variant="secondary" onClick={onRetry}>
            Retry {memberCount(retryable)}
          </Button>
        ) : (
          <p>No retry can ask these members again. Run the session again to count the vote.</p>
        )}
      </div>
    </Callout>
  );
}
