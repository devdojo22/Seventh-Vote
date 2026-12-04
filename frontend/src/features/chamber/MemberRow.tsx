import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { ArrowUpRightIcon } from '@/components/ui/icons';
import { UnreviewedBadge } from '@/features/dossiers/DossierBadges';
import {
  alignment,
  POSTURE_CLASSES,
  postureLabel,
  primaryRole,
  recordDepth,
  sinceYear,
} from '@/lib/members';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { Member, MemberId } from '@/types/member';
import { YOUR_CALL_BADGE_CLASS } from './YourCallControl';

interface MemberRowProps {
  member: Member;
  onOpen: (id: MemberId) => void;
}

export function MemberRow({ member, onOpen }: MemberRowProps) {
  const depth = recordDepth(member);
  const posture = alignment(member);
  const yourCall = useWorkspaceStore((s) => s.calls[member.id]);

  return (
    <button
      type="button"
      className="group flex w-full cursor-pointer flex-col gap-3 p-4 text-left transition-colors hover:bg-paper/60 focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none focus-visible:ring-inset sm:flex-row sm:items-center sm:gap-4 sm:px-5"
      onClick={() => onOpen(member.id)}
    >
      <span className="flex min-w-0 items-center gap-3 sm:w-64 sm:shrink-0">
        <Avatar name={member.name} size="sm" />
        <span className="min-w-0">
          <span className="block truncate font-display text-base leading-tight font-bold text-navy">
            {member.name}
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted">
            {member.district} · Since {sinceYear(member.took_office)}
          </span>
        </span>
      </span>

      <span className="min-w-0 flex-1 truncate text-[13px] text-ink/75">{primaryRole(member)}</span>

      <span className="flex flex-wrap items-center gap-1.5 sm:justify-end">
        <Badge className={POSTURE_CLASSES[posture]}>{postureLabel(posture)}</Badge>
        {yourCall && <Badge className={YOUR_CALL_BADGE_CLASS}>Your call: {yourCall}</Badge>}
        {member.basis === 'unreviewed' && <UnreviewedBadge />}
      </span>

      <span className="flex shrink-0 items-center gap-3 text-[11px] font-medium text-muted">
        <span>
          {depth.label} record{' '}
          <span className="font-semibold text-navy tabular-nums">{depth.percent}/100</span>
        </span>
        <span
          aria-hidden="true"
          className="hidden size-7 place-items-center rounded-full text-muted/70 transition-colors group-hover:bg-navy group-hover:text-gold sm:grid"
        >
          <ArrowUpRightIcon className="size-4" />
        </span>
      </span>
    </button>
  );
}
