import { useCallback } from 'react';
import { useParams } from 'react-router';
import { BackLink } from '@/components/BackLink';
import { PageHeader } from '@/components/PageHeader';
import { SourceLink } from '@/components/SourceLink';
import { StancePill } from '@/components/StancePill';
import { Badge } from '@/components/ui/Badge';
import { BulletList } from '@/components/ui/BulletList';
import { Callout } from '@/components/ui/Callout';
import { Card } from '@/components/ui/Card';
import { Loader } from '@/components/ui/Loader';
import { LoadError } from '@/components/ui/LoadError';
import { SectionHeading } from '@/components/ui/SectionHeading';
import {
  getSimulation,
  type SimulationAnswer,
  type SimulationRun,
} from '@/features/simulation/simulation-api';
import { describeSimulationError } from '@/features/simulation/simulation-errors';
import { formatDateTime } from '@/lib/date-format';
import { useLoad } from '@/lib/use-load';
import { kindLabel, savedOutcome } from './history-labels';

export function RunPage() {
  const { runId = '' } = useParams();
  const fetchRun = useCallback(() => getSimulation(runId), [runId]);
  const { loaded, reload } = useLoad(fetchRun, describeSimulationError);

  return (
    <section className="space-y-8">
      <BackLink to="/history" label="All saved runs" />
      {loaded.state === 'loading' && <Loader label="Loading the run…" />}
      {loaded.state === 'error' && (
        <LoadError title="This run couldn’t be loaded" message={loaded.message} onRetry={reload} />
      )}
      {loaded.state === 'ready' && <SavedRun run={loaded.data} />}
    </section>
  );
}

function SavedRun({ run }: { run: SimulationRun }) {
  const { agenda, analysis } = run;
  const context = agenda.context ?? {};
  const details = [
    agenda.category,
    agenda.ask && `Ask: ${agenda.ask}`,
    context.actionType && `Action: ${context.actionType}`,
    context.committee && `Committee: ${context.committee}`,
    context.committeeChair && `Chair: ${context.committeeChair}`,
    context.fiscalImpact && `Fiscal impact: ${context.fiscalImpact}`,
    context.mayorPriority !== undefined &&
      `Mayor’s priority: ${context.mayorPriority ? 'yes' : 'no'}`,
  ].filter((detail): detail is string => Boolean(detail));

  return (
    <>
      <PageHeader
        eyebrow={kindLabel(run.kind)}
        title={agenda.title}
        description={`Saved ${formatDateTime(run.createdAt)}`}
      />

      <Card className="space-y-4">
        {details.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {details.map((detail) => (
              <Badge key={detail}>{detail}</Badge>
            ))}
          </div>
        )}
        <p className="text-sm leading-relaxed whitespace-pre-line text-ink/80">
          {agenda.description}
        </p>
      </Card>

      {analysis && (
        <Card className="space-y-1.5">
          <p className="text-[11px] font-bold tracking-[0.14em] text-gold uppercase">
            Simulation result
          </p>
          <p className="font-semibold text-navy">{savedOutcome(analysis)}</p>
          <p className="text-[13px] text-muted">
            {analysis.present} present · {analysis.notVoting} not voting
            {analysis.quorum &&
              ` · quorum ${String(analysis.quorum.present)} of ${String(analysis.quorum.required)}`}
          </p>
        </Card>
      )}

      {run.status !== 'done' && (
        <Callout title={run.status === 'running' ? 'This run was still running' : 'Incomplete run'}>
          {run.error || 'Not every member answered.'}
          {run.failures.length > 0 &&
            ` No answer from: ${run.failures.map((f) => f.memberName).join(', ')}.`}
        </Callout>
      )}

      {run.answers.length > 0 && (
        <div className="space-y-4">
          <SectionHeading title="Member reads" note="As saved with this run" />
          <div className="space-y-3">
            {run.answers.map((answer) => (
              <AnswerCard key={answer.memberId} answer={answer} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function AnswerCard({ answer }: { answer: SimulationAnswer }) {
  const lists = [
    { title: 'Concerns', items: answer.concerns },
    { title: 'What could move them', items: answer.levers },
    { title: 'Likely questions', items: answer.questions },
  ].filter((list) => list.items.length > 0);

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-navy">{answer.memberName}</h3>
        {answer.district && <span className="text-xs text-muted">{answer.district}</span>}
        <StancePill stance={answer.stance} />
        <span className="text-xs text-muted">
          {answer.confidence} confidence · dossier v{answer.versionNo}
        </span>
      </div>
      {answer.answer && (
        <p className="text-sm leading-relaxed text-ink/80 italic">“{answer.answer}”</p>
      )}
      {answer.reasoning && (
        <p className="text-sm leading-relaxed text-ink/80">{answer.reasoning}</p>
      )}
      {lists.length > 0 && (
        <div className="grid gap-4 text-[13px] sm:grid-cols-3">
          {lists.map((list) => (
            <div key={list.title} className="space-y-2">
              <p className="font-semibold text-navy">{list.title}</p>
              <BulletList items={list.items} />
            </div>
          ))}
        </div>
      )}
      {answer.citations.length > 0 && (
        <div className="space-y-2 text-[13px]">
          <p className="font-semibold text-navy">Evidence</p>
          <ul className="space-y-1.5">
            {answer.citations.map((citation) => (
              <li key={citation.label} className="leading-snug">
                <span className="font-semibold text-muted">{citation.label}</span> {citation.text}{' '}
                <span className="text-muted">
                  (<SourceLink name={citation.sourceName} url={citation.sourceUrl} />)
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
