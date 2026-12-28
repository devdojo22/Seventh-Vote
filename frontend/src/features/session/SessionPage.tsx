import { useEffect, useMemo, useRef } from 'react';
import { HeaderStat, PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Loader } from '@/components/ui/Loader';
import { LoadError } from '@/components/ui/LoadError';
import { YOUR_CALL_STANCES } from '@/data/stances';
import { ruleOrOrdinary } from '@/lib/simulation/thresholds';
import { useCouncilStore } from '@/stores/council-store';
import { shownPending, useSessionStore } from '@/stores/session-store';
import { SessionResults } from './results/SessionResults';
import { PartialSession } from './PartialSession';
import { SessionForm } from './SessionForm';
import { defaultSessionValues } from './session-schema';

const ERROR_TITLE = 'Couldn’t run the council session';

export function SessionPage() {
  const members = useCouncilStore((s) => s.members);
  const rules = useCouncilStore((s) => s.rules);
  const sessionDefaults = useCouncilStore((s) => s.sessionDefaults);
  const input = useSessionStore((s) => s.input);
  const result = useSessionStore((s) => s.result);
  const completedRuns = useSessionStore((s) => s.completedRuns);
  const restoredRuns = useSessionStore((s) => s.restoredRuns);
  const status = useSessionStore((s) => s.status);
  const run = useSessionStore((s) => s.run);
  const retry = useSessionStore((s) => s.retry);
  const pending = useSessionStore(shownPending);
  const retryFailedMembers = useSessionStore((s) => s.retryFailedMembers);
  const cancel = useSessionStore((s) => s.cancel);
  const restorePending = useSessionStore((s) => s.restorePending);
  const councilReady = useCouncilStore((s) => s.status === 'ready');
  const councilFor = useCouncilStore((s) => s.workspaceId);
  const loading = status.state === 'loading';

  useEffect(() => {
    if (councilReady) void restorePending();
  }, [councilReady, councilFor, restorePending]);

  const formValues = useMemo(
    () => input && { ...input, actionType: ruleOrOrdinary(rules, input.actionType).id },
    [input, rules],
  );
  const session = result;

  const resultsRef = useRef<HTMLDivElement>(null);
  const shownRuns = useRef(completedRuns);
  useEffect(() => {
    if (completedRuns === shownRuns.current) return;
    shownRuns.current = completedRuns;
    resultsRef.current?.scrollIntoView();
  }, [completedRuns]);

  return (
    <section className="space-y-8">
      <PageHeader
        eyebrow="Council Session"
        title="Run a council session"
        description="Describe an agenda item. Each present member’s read is simulated by AI from the evidence in their dossier, then counted against the voting threshold."
        aside={<HeaderStat value={YOUR_CALL_STANCES.length} label="stance levels" />}
      />

      <SessionForm
        key={restoredRuns}
        defaultValues={formValues ?? defaultSessionValues(members, sessionDefaults)}
        onRun={(values) => void run(values)}
        busy={loading}
      />

      {status.state === 'loading' && (
        <div className="space-y-3">
          <Loader
            label={
              status.memberCount === 0
                ? 'Counting the vote…'
                : `Simulating ${String(status.memberCount)} ${status.memberCount === 1 ? 'member' : 'members'}…`
            }
            rows={3}
          />
          <div className="flex justify-end">
            <Button variant="secondary" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {status.state === 'error' &&
        (status.retryable ? (
          <LoadError title={ERROR_TITLE} message={status.message} onRetry={() => void retry()} />
        ) : (
          <Callout title={status.title ?? ERROR_TITLE}>
            <span role="alert">{status.message}</span>
          </Callout>
        ))}

      {pending && !loading && (
        <PartialSession pending={pending} onRetry={() => void retryFailedMembers()} />
      )}

      {session && !loading && !pending && (
        <div ref={resultsRef} key={completedRuns} className="animate-fade-in scroll-mt-20">
          <SessionResults analysis={session.analysis} input={session.input} />
        </div>
      )}
    </section>
  );
}
