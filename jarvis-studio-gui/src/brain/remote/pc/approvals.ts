/**
 * Approval challenges: parsing one host-signed challenge, and the per-task book of
 * outstanding challenges plus the set of explicitly subscribed task ids.
 */

import { objectOf } from "./envelope";

export interface ActiveApprovalChallenge {
  taskId: string;
  approvalId: string;
  stepId: string;
  actionDigest: string;
  expiresAt: number;
  expiresAtMs: number;
}

const ACTION_DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/i;

export function approvalChallengeOf(
  value: unknown,
  taskId: string,
): ActiveApprovalChallenge | null {
  const data = objectOf(value);
  if (!data) return null;
  const approvalId =
    typeof data.approval_id === "string"
      ? data.approval_id.trim()
      : typeof data.challenge_id === "string"
        ? data.challenge_id.trim()
        : "";
  const stepId = typeof data.step_id === "string" ? data.step_id.trim() : "";
  const actionDigest =
    typeof data.action_digest === "string" ? data.action_digest.trim().toLowerCase() : "";
  const expiresAt = Number(data.expires_at);
  const expiresAtMs = expiresAt < 1_000_000_000_000 ? expiresAt * 1000 : expiresAt;
  if (
    !taskId ||
    !approvalId ||
    approvalId.length > 256 ||
    !stepId ||
    stepId.length > 256 ||
    !ACTION_DIGEST.test(actionDigest) ||
    !Number.isFinite(expiresAt) ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= Date.now()
  ) {
    return null;
  }
  return { taskId, approvalId, stepId, actionDigest, expiresAt, expiresAtMs };
}

/**
 * Outstanding approval challenges, keyed by task id.
 *
 * This was a SINGLE slot, but several tasks can be subscribed at once (Task
 * Center) and each raises its own challenge. Task B's challenge wiped task A's
 * before the authorization check, so answering A's still-visible dialog failed the
 * `id !== challenge.stepId` test, A's approval became unrecoverable, and A sat in
 * awaitingUser until it timed out. A newer challenge still replaces an older one
 * FOR THE SAME TASK, which is the only case where superseding was intended.
 */
export class ApprovalBook {
  readonly active = new Map<string, ActiveApprovalChallenge>();
  /** Task ids whose subscriptions were explicitly queued on this authenticated
   * connection. This preserves exact approval correlation after WebView restart,
   * when no in-memory runTask Promise exists but Task Center resubscribes. */
  readonly subscribedTaskIds = new Set<string>();
}
