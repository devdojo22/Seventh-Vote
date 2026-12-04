import { useEffect, useState } from 'react';
import { useCouncilStore } from '@/stores/council-store';
import type { CouncilOfficer } from '@/types/council';
import { officersOn, todayIso, type OfficerTerm } from './council-leadership';
import { listOfficers } from './officers-api';

export function useCurrentOfficers(): CouncilOfficer[] {
  const workspaceId = useCouncilStore((s) => s.workspaceId);
  const [terms, setTerms] = useState<OfficerTerm[]>([]);

  useEffect(() => {
    let active = true;
    listOfficers().then(
      (list) => {
        if (active) setTerms(list);
      },
      () => {
        if (active) setTerms([]);
      },
    );
    return () => {
      active = false;
    };
  }, [workspaceId]);

  return officersOn(terms, todayIso());
}
