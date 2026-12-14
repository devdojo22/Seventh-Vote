import { describe, expect, it } from 'vitest';
import { REVIEW_ACTION_TARGETS, reviewActionsFor, withdrawBlockedReason } from './review-actions';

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
