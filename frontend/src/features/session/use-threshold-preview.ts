import { useEffect, useState } from 'react';
import { getThreshold, type ThresholdQuery } from '@/features/simulation/simulation-api';
import { useCouncilStore } from '@/stores/council-store';
import type { Threshold } from '@/types/simulation';

/** Attendance clicks come in bursts: ask once they pause, not once per click. */
const THRESHOLD_PREVIEW_DEBOUNCE_MS = 250;

export interface ThresholdPreview {
  /** The last answer: `undefined` until the first, `null` when it couldn't be had. */
  threshold: Threshold | null | undefined;
  /** The answer is for an earlier action type or attendance, and the current one is still loading. It is kept so
   * the preview doesn't flicker, but must be shown as out of date. */
  stale: boolean;
}

/** M6: the threshold the server would count this session against, for the Session form's preview. */
export function useThresholdPreview({ actionRule, present, recused }: ThresholdQuery): ThresholdPreview {
  const workspaceId = useCouncilStore((s) => s.workspaceId);
  const queryKey = JSON.stringify([workspaceId, actionRule, present, recused]);
  const [answer, setAnswer] = useState<{ queryKey: string; threshold: Threshold | null }>();

  useEffect(() => {
    const controller = new AbortController();
    const settle = (threshold: Threshold | null) => {
      if (!controller.signal.aborted) setAnswer({ queryKey, threshold });
    };
    const timer = setTimeout(() => {
      getThreshold({ actionRule, present, recused }, { signal: controller.signal }).then(settle, () =>
        settle(null),
      );
    }, THRESHOLD_PREVIEW_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [queryKey, actionRule, present, recused]);

  return { threshold: answer?.threshold, stale: answer !== undefined && answer.queryKey !== queryKey };
}
