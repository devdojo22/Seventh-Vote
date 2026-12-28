import { useEffect, useState } from 'react';
import { getThreshold, type ThresholdQuery } from '@/features/simulation/simulation-api';
import { useCouncilStore } from '@/stores/council-store';
import type { Threshold } from '@/types/simulation';

const THRESHOLD_PREVIEW_DEBOUNCE_MS = 250;

export interface ThresholdPreview {
  threshold: Threshold | null | undefined;
  stale: boolean;
}

export function useThresholdPreview({
  actionRule,
  present,
  recused,
}: ThresholdQuery): ThresholdPreview {
  const workspaceId = useCouncilStore((s) => s.workspaceId);
  const queryKey = JSON.stringify([workspaceId, actionRule, present, recused]);
  const [answer, setAnswer] = useState<{ queryKey: string; threshold: Threshold | null }>();

  useEffect(() => {
    const controller = new AbortController();
    const settle = (threshold: Threshold | null) => {
      if (!controller.signal.aborted) setAnswer({ queryKey, threshold });
    };
    const timer = setTimeout(() => {
      getThreshold({ actionRule, present, recused }, { signal: controller.signal }).then(
        settle,
        () => settle(null),
      );
    }, THRESHOLD_PREVIEW_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [queryKey, actionRule, present, recused]);

  return {
    threshold: answer?.threshold,
    stale: answer !== undefined && answer.queryKey !== queryKey,
  };
}
