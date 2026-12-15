import type { CouncilProfileSettings } from '@/features/access/access-api';
import { councilConfigFor } from '@/lib/council-profile';
import type { CouncilConfig } from '@/types/council';

/** A filled-in council profile, as the auth service returns it (Memphis wording, from migration 0020). */
export const TEST_COUNCIL_PROFILE: CouncilProfileSettings = {
  termLabel: '2024–27',
  snapshotLabel: 'Research snapshot · Dec 3, 2026',
  snapshotNote: 'Runs against the Dec 3 public-record snapshot.',
  rulesOfProcedure: {
    name: 'Memphis City Council Rules of Procedure',
    url: 'https://memphistn.gov/wp-content/uploads/2025/09/Council-Rules-of-Procedure-092025.pdf',
    label: 'Council Rules of Procedure (through Sep. 9, 2025)',
  },
  procedure: {
    oneShotStakes: {
      title: 'One-shot stakes · Rule 39b',
      body: 'Once an item is finally approved or rejected, it cannot return to the agenda for six months (at least 12 official weekly meetings).',
    },
    committeeReferralHint: 'Rules 38a and 39c require committee referral for non-routine items.',
    committeeChairHint: 'The committee chair’s name appears with the item after committee action.',
    attendanceNote:
      'Absent and recused members are excluded from “majority present” math. Full-membership thresholds stay fixed.',
    consentNote:
      'Rule 45 allows any one member to pull an item from consent for normal handling. Focus on objection risk, not a passage count.',
  },
  research: {
    sourceCaveats: [
      'Citizen Portal AI recaps are flagged for verification against official minutes.',
    ],
    knownLimitations: 'Freshman members have thinner records.',
  },
};

export function testCouncilConfig(seatCount: number): CouncilConfig {
  return councilConfigFor(seatCount, {
    name: 'Memphis City Council',
    voteRules: null,
    councilProfile: TEST_COUNCIL_PROFILE,
  });
}
