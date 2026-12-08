import type { CheckMode, CheckRecord } from './types';

export type ApprovalTarget = { mode: CheckMode; reviewId?: string; autoTestId?: string };
export type ApprovalAction = {
  kind: 'request' | 'decide';
  revision: string;
  decision?: 'accepted' | 'rejected';
  reason?: string;
  automatic?: false;
};
export type CheckResultApproval = {
  eligible: boolean;
  owner: boolean;
  revision?: string;
  approval?: { decision: 'accepted' | 'rejected' | null; reason: string | null; actor: string | null; at: string | null } | null;
};

export function approvalTarget(check: CheckRecord): ApprovalTarget {
  return { mode: check.requestedMode ?? check.mode, reviewId: check.reviewId, autoTestId: check.autoTestId };
}
