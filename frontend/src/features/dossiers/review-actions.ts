import type { ReviewStatus } from '@/types/dossier';
import type { DossierVersion } from './dossier-api';
import { currentVersionFromConflict, isStatusUnchanged } from './dossier-errors';
import type { DossierAccess } from './use-dossier-access';

export type ReviewAction = 'submit' | 'withdraw' | 'approve' | 'sendBack';

export function opensDialog(action: ReviewAction): action is 'approve' | 'sendBack' {
  return action === 'approve' || action === 'sendBack';
}

export type ReviewFailure = 'refresh' | 'dialog' | 'notice';

export function reviewFailure(action: ReviewAction, error: unknown): ReviewFailure {
  if (isStatusUnchanged(error)) return 'refresh';
  if (opensDialog(action) && currentVersionFromConflict(error) === null) return 'dialog';
  return 'notice';
}

export const REVIEW_ACTION_TARGETS: Record<ReviewAction, ReviewStatus> = {
  submit: 'in_review',
  withdraw: 'draft',
  approve: 'approved',
  sendBack: 'draft',
};

export const REVIEW_ACTION_LABELS: Record<ReviewAction, string> = {
  submit: 'Submit for review',
  withdraw: 'Withdraw',
  approve: 'Approve',
  sendBack: 'Send back',
};

export const REVIEW_ACTION_DONE: Record<ReviewAction, string> = {
  submit: 'Submitted for review',
  withdraw: 'Withdrawn from review',
  approve: 'Version approved',
  sendBack: 'Sent back to draft',
};

export function reviewActionsFor(
  version: Pick<DossierVersion, 'status' | 'submittedBy'>,
  access: Pick<DossierAccess, 'canEdit' | 'canApprove'>,
  userId: string,
): ReviewAction[] {
  switch (version.status) {
    case 'draft':
      return [
        ...(access.canEdit ? (['submit'] as const) : []),
        ...(access.canApprove ? (['approve'] as const) : []),
      ];
    case 'in_review': {
      const isSubmitter = access.canEdit && version.submittedBy === userId;
      return [
        ...(access.canApprove ? (['approve'] as const) : []),
        ...(isSubmitter ? (['withdraw'] as const) : []),
        ...(access.canApprove && !isSubmitter ? (['sendBack'] as const) : []),
      ];
    }
    case 'approved':
      return [];
  }
}

export function withdrawBlockedReason(
  version: Pick<DossierVersion, 'status' | 'submittedBy'>,
  access: Pick<DossierAccess, 'canEdit' | 'canApprove'>,
  userId: string,
): string | null {
  if (version.status !== 'in_review' || version.submittedBy !== userId || access.canEdit)
    return null;
  return access.canApprove
    ? 'You submitted this version, but you can no longer edit dossiers, so you can’t withdraw it. You can still approve it, or send it back to draft with a note.'
    : 'You submitted this version, but you can no longer edit dossiers, so you can’t withdraw it. Someone who can approve dossiers can approve it or send it back to draft.';
}
