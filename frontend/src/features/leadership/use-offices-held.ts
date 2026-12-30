import { useEffect, useState } from 'react';
import { officesHeldBy, todayIso } from './council-leadership';
import { listOfficers } from './officers-api';

export function useOfficesHeld(memberId: string): string[] {
  const [offices, setOffices] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    listOfficers().then(
      (terms) => {
        if (active) setOffices(officesHeldBy(terms, memberId, todayIso()));
      },
      () => {
        if (active) setOffices([]);
      },
    );
    return () => {
      active = false;
    };
  }, [memberId]);

  return offices;
}
