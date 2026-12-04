import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { CheckIcon, DownloadIcon } from '@/components/ui/icons';
import { SectionHeading } from '@/components/ui/SectionHeading';
import { CATEGORY_LABELS } from '@/data/agenda';
import { Spinner } from '@/features/auth/AuthControls';
import { useAppStore } from '@/stores/app-store';
import { useCouncilStore } from '@/stores/council-store';
import { useSessionStore } from '@/stores/session-store';
import type { SessionAnalysis, SessionInput } from '@/types/simulation';
import { buildSessionReport } from '../report/session-report';
import { comparisonByMember } from '../session-comparison';
import { ComparisonPanel } from './ComparisonPanel';
import { ConsentPanel } from './ConsentPanel';
import { MemberReadCard } from './MemberReadCard';
import { OutreachList } from './OutreachList';
import { PivotalPanel } from './PivotalPanel';
import { resultNotices } from './result-notices';
import { ResultNotices } from './ResultNotices';
import { TallyPanel } from './TallyPanel';
import { ThresholdFigure } from './ThresholdFigure';
import { WhipPanel } from './WhipPanel';

const DETAIL_TAG_CLASS =
  'inline-flex items-center rounded-lg bg-paper px-3 py-1.5 text-[13px] font-medium text-ink/80';

function useReportDownload(analysis: SessionAnalysis, input: SessionInput) {
  const config = useCouncilStore((s) => s.config);
  const showToast = useAppStore((s) => s.showToast);
  const [preparing, setPreparing] = useState(false);

  const download = async () => {
    setPreparing(true);
    try {
      const report = buildSessionReport(analysis, input, config, new Date());
      const { downloadSessionReport } = await import('../report/download-session-report');
      await downloadSessionReport(report);
    } catch {
      showToast('The PDF couldn’t be created. Try again.');
    } finally {
      setPreparing(false);
    }
  };
  return { preparing, download };
}

export function SessionResults({
  analysis,
  input,
}: {
  analysis: SessionAnalysis;
  input: SessionInput;
}) {
  const oneShot = useCouncilStore((s) => s.config.procedure.oneShotStakes);
  const report = useReportDownload(analysis, input);
  const { rows, rule, voting, notVoting, outcome } = analysis;
  const isConsent = outcome === 'consent';
  const notices = resultNotices(analysis, oneShot);
  const actualByMember = comparisonByMember(useSessionStore((s) => s.comparison)); // M5/05

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="flex flex-col gap-3 font-jakarta sm:flex-row sm:items-center sm:justify-between">
          <p
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-2 self-start rounded-full bg-pine-bg px-3.5 py-1.5 text-[13px] font-semibold text-pine"
          >
            <CheckIcon className="size-4 shrink-0" />
            Session complete · {voting.length} {voting.length === 1 ? 'read' : 'reads'}
          </p>
          <Button
            variant="secondary"
            onClick={() => void report.download()}
            disabled={report.preparing}
            aria-busy={report.preparing}
          >
            {report.preparing ? <Spinner /> : <DownloadIcon className="size-4" />}
            {report.preparing ? 'Preparing PDF…' : 'Download PDF brief'}
          </Button>
        </div>

        <div className="flex flex-col items-stretch justify-between gap-8 rounded-panel border border-line bg-white p-6 font-jakarta shadow-panel lg:flex-row lg:items-center lg:p-9">
          <div className="min-w-0 space-y-3 lg:max-w-[560px]">
            <p className="text-[11px] font-bold tracking-[0.14em] text-gold uppercase">
              Simulation result
            </p>
            <h2 className="text-[26px] leading-[1.15] font-extrabold tracking-[-0.03em] text-navy sm:text-[32px]">
              {input.title}
            </h2>
            <p className="text-sm text-muted">
              {CATEGORY_LABELS[input.category]} · {rule.label} · {input.ask}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <span className={DETAIL_TAG_CLASS}>
                Committee: {input.committee || 'Not entered'}
              </span>
              <span className={DETAIL_TAG_CLASS}>
                Chair: {input.committeeChair || 'Chair not entered'}
              </span>
              <span className={DETAIL_TAG_CLASS}>
                {voting.length} present · {notVoting} not voting
              </span>
            </div>
          </div>
          <ThresholdFigure analysis={analysis} />
        </div>

        <ResultNotices notices={notices} />
      </div>

      {isConsent ? (
        <ConsentPanel objectors={analysis.consentObjectors} />
      ) : (
        <>
          <TallyPanel analysis={analysis} />
          <div className="space-y-4">
            <SectionHeading
              title="Whip count"
              note="Server count against the workspace threshold"
            />
            <WhipPanel analysis={analysis} />
          </div>
          <div className="space-y-4">
            <SectionHeading title="Who is pivotal?" note="One-member threshold test" />
            <PivotalPanel analysis={analysis} />
          </div>
        </>
      )}

      <div className="space-y-4">
        <SectionHeading
          title="Member-by-member read"
          note={
            isConsent
              ? 'Objector lens · select a row for evidence'
              : 'Select a row for reasoning and sources'
          }
        />
        <div className="space-y-2.5">
          {rows.map((row) => (
            <MemberReadCard
              key={row.member.id}
              row={row}
              noDirectEvidence={analysis.evidenceGap.members.some(
                (gap) => gap.member.id === row.member.id,
              )}
              comparison={actualByMember.get(row.member.id)}
            />
          ))}
        </div>
      </div>

      <OutreachList analysis={analysis} />

      <div className="space-y-4">
        <SectionHeading title="Compare with the actual vote" note="Session-only · not saved" />
        <ComparisonPanel analysis={analysis} />
      </div>
    </div>
  );
}
