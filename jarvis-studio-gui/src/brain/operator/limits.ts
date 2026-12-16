/**
 * Time limits around a native phone task, in one place so they can't drift apart.
 *
 * The task's journal row is created (with its deadline) BEFORE the R2 consent prompt,
 * and the native operator's own clock only starts after it. The journal rejects every
 * checkpoint and the final commit past its deadline, so a deadline shorter than
 * consent + the operator's budget + its completion check turned finished tasks into
 * `verification_commit_failed` (the old 450s < 90s + 420s + verification).
 *
 * The OPERATOR_* values mirror OperatorCore.kt (`OperatorLoop` companion);
 * limits.test.ts reads that file and fails when they drift.
 */

/** How long a consent/approval prompt waits for the user before it counts as a denial
 *  (useTaskCenter.js). Nothing that parks a task on a prompt may park it forever. */
export const APPROVAL_PROMPT_TIMEOUT_MS = 90_000;

/** OperatorCore.kt `HARD_DEADLINE_MS`: the operator's wall-clock ceiling, extensions included. */
export const OPERATOR_HARD_DEADLINE_MS = 420_000;
/** OperatorCore.kt `MODEL_TIMEOUT_MS`: one model request's read timeout. */
export const OPERATOR_MODEL_TIMEOUT_MS = 90_000;
/** OperatorCore.kt `VERIFY_ATTEMPTS`: completion-check calls per look. */
export const OPERATOR_VERIFY_ATTEMPTS = 3;

/**
 * After the hard deadline the operator can still finish the model step in flight, then
 * verify: up to two looks (element list, then a screenshot "second look"), each up to
 * VERIFY_ATTEMPTS calls. Counted at one model timeout per call. Not a strict bound: one
 * native call can fail over across routes and rate-limit waits; this covers the case
 * where each call answers or fails within its own timeout.
 */
export const OPERATOR_VERIFICATION_HEADROOM_MS =
  OPERATOR_MODEL_TIMEOUT_MS + 2 * OPERATOR_VERIFY_ATTEMPTS * OPERATOR_MODEL_TIMEOUT_MS;

/** The journal deadline a phone task is begun with (handlers/phone.ts). */
export const OPERATOR_JOURNAL_DEADLINE_MS =
  APPROVAL_PROMPT_TIMEOUT_MS + OPERATOR_HARD_DEADLINE_MS + OPERATOR_VERIFICATION_HEADROOM_MS;
