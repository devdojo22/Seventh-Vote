import { thresholdExplanation } from '@/lib/simulation/session-summary';
import type { CouncilConfig } from '@/types/council';
import type { SessionAnalysis } from '@/types/simulation';

export type ResultNoticeKind = 'drafts' | 'evidence' | 'abstentions' | 'oneShot' | 'threshold';

export interface ResultNotice {
  kind: ResultNoticeKind;
  title: string;
  body: string;
  attention: boolean;
}

function names(rows: readonly { member: { name: string } }[]): string {
  const all = rows.map((r) => r.member.name);
  return all.length <= 1
    ? (all[0] ?? '')
    : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;
}

function draftsNotice({ rows }: SessionAnalysis): ResultNotice | null {
  const drafts = rows.filter((r) => r.member.basis === 'unreviewed').length;
  if (drafts === 0) return null;
  return {
    kind: 'drafts',
    title: `Unreviewed drafts in ${String(drafts)} of ${String(rows.length)} reads`,
    body: `${drafts === 1 ? 'This member runs' : 'These members run'} on their latest saved dossier until a version is approved.`,
    attention: true,
  };
}

function evidenceNotice({ evidenceGap }: SessionAnalysis): ResultNotice | null {
  const n = evidenceGap.members.length;
  if (n === 0) return null;
  const who = names(evidenceGap.members);
  if (evidenceGap.decisive) {
    return {
      kind: 'evidence',
      title: 'Projection unreliable: not enough evidence',
      body: `${who} ${n === 1 ? 'has' : 'have'} no direct evidence on this item and could decide the result. Add evidence or check with them directly.`,
      attention: true,
    };
  }
  return {
    kind: 'evidence',
    title:
      n === 1
        ? 'One member has no direct evidence'
        : `${String(n)} members have no direct evidence`,
    body: `${who} ${n === 1 ? 'is' : 'are'} shown as Undecided and ${n === 1 ? 'doesn’t' : 'don’t'} change the projected result.`,
    attention: true,
  };
}

export function abstentionNotice({ abstentions }: SessionAnalysis): ResultNotice | null {
  const n = abstentions.members.length;
  if (n === 0) return null;
  return {
    kind: 'abstentions',
    title:
      n === 1 ? 'One member predicted to abstain' : `${String(n)} members predicted to abstain`,
    body: `${names(abstentions.members)} ${n === 1 ? 'is' : 'are'} expected to be present but vote neither yes nor no. How abstentions count isn’t settled yet: for now ${n === 1 ? 'this member is' : 'they are'} counted like an undecided member, present and not voting yes.`,
    attention: false,
  };
}

export function resultNotices(
  analysis: SessionAnalysis,
  oneShot: CouncilConfig['procedure']['oneShotStakes'],
): ResultNotice[] {
  const { threshold } = analysis;
  return [
    draftsNotice(analysis),
    evidenceNotice(analysis),
    abstentionNotice(analysis),
    oneShot && {
      kind: 'oneShot' as const,
      title: oneShot.title,
      body: oneShot.body,
      attention: false,
    },
    {
      kind: 'threshold' as const,
      title: threshold.note,
      body: thresholdExplanation(analysis),
      attention: !threshold.verified,
    },
  ].filter((notice): notice is ResultNotice => Boolean(notice));
}

export function attentionCount(notices: readonly ResultNotice[]): number {
  return notices.filter((notice) => notice.attention).length;
}
