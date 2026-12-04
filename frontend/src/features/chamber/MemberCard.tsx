import { Badge } from '@/components/ui/Badge';
import { Meter } from '@/components/ui/Meter';
import {
  alignment,
  initials,
  POSTURE_CLASSES,
  postureLabel,
  primaryRole,
  recordDepth,
  sinceYear,
} from '@/lib/members';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { Member, MemberId } from '@/types/member';
import { YOUR_CALL_BADGE_CLASS } from './YourCallControl';

const TAG_CLASS =
  'inline-flex items-center rounded-lg px-3 py-1.5 text-xs leading-none font-semibold';

interface MemberCardProps {
  member: Member;
  onOpen: (id: MemberId) => void;
}

export function MemberCard({ member, onOpen }: MemberCardProps) {
  const depth = recordDepth(member);
  const posture = alignment(member);
  const yourCall = useWorkspaceStore((s) => s.calls[member.id]);
  const isDraft = member.basis === 'unreviewed';

  return (
    <button
      type="button"
      className="group relative flex min-w-0 cursor-pointer flex-col rounded-2xl border border-line bg-white p-6 text-left shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:border-navy/20 hover:shadow-elevated focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
      onClick={() => onOpen(member.id)}
    >
      <span className="flex items-start gap-3.5">
        <span
          aria-hidden="true"
          className="grid size-11 shrink-0 place-items-center rounded-full bg-navy text-sm font-bold text-white"
        >
          {initials(member.name)}
        </span>
        <span className="min-w-0 flex-1 pt-0.5">
          <span className="block truncate text-base leading-tight font-bold text-navy">
            {member.name}
          </span>
          <span className="mt-1 block truncate text-[13px] text-muted">
            {member.district} · Since {sinceYear(member.took_office)}
          </span>
        </span>
        {isDraft && (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-bg px-2.5 py-1 text-xs leading-none font-semibold text-amber">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-gold" />
            Draft
            <span className="sr-only">: unreviewed dossier</span>
          </span>
        )}
      </span>

      <span className="mt-4 mb-4 line-clamp-2 min-h-[2.75rem] text-sm leading-relaxed text-ink/80">
        {primaryRole(member)}
      </span>

      <span className="mt-auto flex flex-wrap items-center gap-1.5">
        <span className={`${TAG_CLASS} ${POSTURE_CLASSES[posture]}`}>{postureLabel(posture)}</span>
        {yourCall && <Badge className={YOUR_CALL_BADGE_CLASS}>Your call: {yourCall}</Badge>}
      </span>

      <span className="mt-5 grid gap-2.5 border-t border-line2 pt-4 text-[13px] text-muted">
        <span className="flex items-center justify-between gap-3">
          <span>{depth.label} record</span>
          <span className="tabular-nums">
            <strong className="text-[15px] font-bold text-navy">{depth.percent}</strong>/100
          </span>
        </span>
        <Meter
          percent={depth.percent}
          label={`${depth.label} record, ${String(depth.percent)} out of 100`}
          className="h-1!"
        />
      </span>
    </button>
  );
}
