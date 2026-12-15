-- 0020_workspace_council_profile
-- M6 (frontend runs on the backend, no local data): each workspace's council profile, the display text
-- around its simulations: term label, data-snapshot label and note, Rules of Procedure link, procedure notes
-- and research caveats. It is NULL until set; the frontend then shows neutral text. The shape is validated by
-- the auth service (council-profile.ts); stored values it cannot read are treated as NULL.
--
-- Additive. The Memphis City Council workspace then gets its profile, moved here from the frontend's
-- data/council.ts, with the same text.
-- To roll back: `ALTER TABLE "workspaces" DROP COLUMN "council_profile";` (drops the CHECK with it), then
-- `npx prisma migrate resolve --rolled-back 0020_workspace_council_profile`.

ALTER TABLE "workspaces" ADD COLUMN "council_profile" JSONB;

ALTER TABLE "workspaces"
  ADD CONSTRAINT "workspaces_council_profile_check"
  CHECK ("council_profile" IS NULL OR jsonb_typeof("council_profile") = 'object');

UPDATE "workspaces"
SET "council_profile" = '{
  "termLabel": "2024–27",
  "snapshotLabel": "Research snapshot · Dec 3, 2026",
  "snapshotNote": "Runs against the Dec 3 public-record snapshot.",
  "rulesOfProcedure": {
    "name": "Memphis City Council Rules of Procedure",
    "url": "https://memphistn.gov/wp-content/uploads/2025/09/Council-Rules-of-Procedure-092025.pdf",
    "label": "Council Rules of Procedure (through Sep. 9, 2025)"
  },
  "procedure": {
    "oneShotStakes": {
      "title": "One-shot stakes · Rule 39b",
      "body": "Once an item is finally approved or rejected, it cannot return to the agenda for six months (at least 12 official weekly meetings)."
    },
    "committeeReferralHint": "Rules 38a and 39c require committee referral for non-routine items.",
    "committeeChairHint": "The committee chair’s name appears with the item after committee action.",
    "attendanceNote": "Absent and recused members are excluded from “majority present” math. Full-membership thresholds stay fixed. Recusal denominator treatment is a rehearsal assumption pending Charter or legal verification.",
    "consentNote": "Rule 45 allows any one member to pull an item from consent for normal handling. Focus on objection risk, not a passage count."
  },
  "research": {
    "sourceCaveats": ["Citizen Portal AI recaps are flagged for verification against official minutes."],
    "knownLimitations": "Freshman members have thinner records; Janika White has frequent recusals; several Citizen Portal vote summaries remain unverified against official minutes."
  }
}'::jsonb
WHERE "slug" = 'memphis-city-council';
