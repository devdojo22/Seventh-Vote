import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/http';
import {
  opensDialog,
  REVIEW_ACTION_TARGETS,
  reviewActionsFor,
  reviewFailure,
  withdrawBlockedReason,
  type ReviewAction,
} from './review-actions';

const ME = 'user-me';
const SOMEONE = 'user-other';

const viewer = { canEdit: false, canApprove: false };
const editor = { canEdit: true, canApprove: false };
const approver = { canEdit: false, canApprove: true };
const both = { canEdit: true, canApprove: true };

const draft = { status: 'draft', submittedBy: null } as const;
const inReviewBy = (submittedBy: string) => ({ status: 'in_review', submittedBy }) as const;
const approved = { status: 'approved', submittedBy: null } as const;

describe('reviewActionsFor', () => {
  it('offers nothing to someone who can only view', () => {
    expect(reviewActionsFor(draft, viewer, ME)).toEqual([]);
    expect(reviewActionsFor(inReviewBy(SOMEONE), viewer, ME)).toEqual([]);
  });

  it('on a draft: editors submit, approvers approve directly', () => {
    expect(reviewActionsFor(draft, editor, ME)).toEqual(['submit']);
    expect(reviewActionsFor(draft, approver, ME)).toEqual(['approve']);
    expect(reviewActionsFor(draft, both, ME)).toEqual(['submit', 'approve']);
  });

  it('in review: only the submitter may withdraw, and only while they can still edit', () => {
    expect(reviewActionsFor(inReviewBy(ME), editor, ME)).toEqual(['withdraw']);
    expect(reviewActionsFor(inReviewBy(SOMEONE), editor, ME)).toEqual([]);
    expect(reviewActionsFor(inReviewBy(ME), viewer, ME)).toEqual([]);
  });

  it('in review: an approver can approve or send back someone else’s version', () => {
    expect(reviewActionsFor(inReviewBy(SOMEONE), approver, ME)).toEqual(['approve', 'sendBack']);
  });

  it('in review: an approver who submitted it withdraws rather than sends back', () => {
    expect(reviewActionsFor(inReviewBy(ME), both, ME)).toEqual(['approve', 'withdraw']);
  });

  it('an approved version offers no action: editing it starts a new draft instead', () => {
    for (const access of [viewer, editor, approver, both]) {
      expect(reviewActionsFor(approved, access, ME)).toEqual([]);
    }
  });

  it('each action moves the version to the status the API expects', () => {
    expect(REVIEW_ACTION_TARGETS).toEqual({
      submit: 'in_review',
      withdraw: 'draft',
      approve: 'approved',
      sendBack: 'draft',
    });
  });
});

describe('withdrawBlockedReason', () => {
  it('explains why a submitter who lost the edit grant can’t withdraw', () => {
    expect(withdrawBlockedReason(inReviewBy(ME), viewer, ME)).toContain('can’t withdraw it');
    expect(withdrawBlockedReason(inReviewBy(ME), approver, ME)).toContain('You can still approve it');
  });

  it('says nothing when the rule doesn’t apply', () => {
    expect(withdrawBlockedReason(inReviewBy(ME), editor, ME)).toBeNull();
    expect(withdrawBlockedReason(inReviewBy(SOMEONE), viewer, ME)).toBeNull();
    expect(withdrawBlockedReason(draft, viewer, ME)).toBeNull();
    expect(withdrawBlockedReason(approved, viewer, ME)).toBeNull();
  });
});

const ALL_ACTIONS: ReviewAction[] = ['submit', 'withdraw', 'approve', 'sendBack'];
const statusUnchanged = new ApiError(409, 'Already in that status.', { code: 'status_unchanged' });
const versionConflict = new ApiError(409, 'A newer version exists.', {
  code: 'version_conflict',
  details: { currentVersionNo: 4 },
});
const forbidden = new ApiError(403, 'Not allowed.');

describe('opensDialog', () => {
  it('is true only for approve and send back', () => {
    expect(ALL_ACTIONS.filter(opensDialog)).toEqual(['approve', 'sendBack']);
  });
});

describe('reviewFailure', () => {
  it('a status that was already set just refreshes, whatever the action', () => {
    for (const action of ALL_ACTIONS) {
      expect(reviewFailure(action, statusUnchanged)).toBe('refresh');
    }
  });

  it('approve or send back failing without a version conflict stays in the dialog', () => {
    expect(reviewFailure('approve', forbidden)).toBe('dialog');
    expect(reviewFailure('sendBack', forbidden)).toBe('dialog');
    expect(reviewFailure('approve', new NetworkError('Network request failed'))).toBe('dialog');
  });

  it('approve or send back hitting a newer version closes the dialog with a notice', () => {
    expect(reviewFailure('approve', versionConflict)).toBe('notice');
    expect(reviewFailure('sendBack', versionConflict)).toBe('notice');
  });

  it('submit and withdraw have no dialog, so any failure is a notice', () => {
    for (const error of [forbidden, versionConflict, new NetworkError('Network request failed')]) {
      expect(reviewFailure('submit', error)).toBe('notice');
      expect(reviewFailure('withdraw', error)).toBe('notice');
    }
  });

  it('a version conflict without a readable version number counts as no conflict', () => {
    const unreadable = new ApiError(409, 'Conflict.', { code: 'version_conflict', details: {} });
    expect(reviewFailure('approve', unreadable)).toBe('dialog');
    expect(reviewFailure('submit', unreadable)).toBe('notice');
  });
});
