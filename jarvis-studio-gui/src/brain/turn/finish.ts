/**
 * After a turn's rounds: the objective completion review (completion.ts), then the
 * workflow's final state and the turn's status. A tool receipt proves its own action; the
 * review proves the user's task; the model's wording never promotes either (rule 3).
 */

import type { DispatchDeps } from "../tools/dispatch";
import { LOAD_TOOLS } from "../tools/registry";
import type { Workflow } from "../workflow";
import type { RouteEvent } from "../ask";
import type { CompletionVerdict } from "../completion";
import { count } from "../toolMetrics";
import { claimedWithoutActing, partialReply } from "../replyChecks";
import type { TurnResult } from "../loop";
import type { ScopedDeps } from "./setup";

/** Whether the turn's work gets a completion review: it wasn't settled by its own
 *  receipt, wasn't stopped, and ran something that succeeded and isn't pending. */
export function needsReview(output: TurnResult, run: Workflow, scopedDeps: ScopedDeps): boolean {
  return (
    !output.settled &&
    !scopedDeps.shouldStopPhoneTask() &&
    run.state !== "suspended" &&
    !!run.results.length &&
    (run.results.length > 1 || run.results[0]!.ok) &&
    !run.pending &&
    !output.toolResults.some((r) => r.error === "cancelled")
  );
}

/** The verdict's one remaining item when an action is unverified or blocked and no review
 *  model is asked: the reply then marks each such step itself. */
export const EARLIER_UNVERIFIED = "An earlier action could not be verified";

/** Steps of the request that were refused and never ran later in the turn. */
function neverRan(output: TurnResult, notRun: Set<string>): string[] {
  return [...notRun].filter(
    (name) => !output.toolResults.some((result) => result.call?.name === name),
  );
}

/** Starts the review; true when an earlier action is unverified (then no model is asked). */
export function beginReview(run: Workflow, deps: DispatchDeps): boolean {
  const uncertain = run.results.some((r) => r.status === "unverified" || r.status === "blocked");
  if (run.metrics && deps.verifyCompletion && !uncertain) run.metrics.model_decisions++;
  return uncertain;
}

/** Counts the review model's requests, fallbacks and hedges against the workflow. */
export function reviewObserver(run: Workflow): (event: RouteEvent) => void {
  return (event) =>
    count(
      run.metrics,
      event === "request" ? "model_requests" : event === "fallback" ? "fallbacks" : "hedges",
    );
}

/** Records the verdict; one short of "succeeded" suspends the workflow and says what is
 *  still unconfirmed (a read-only turn keeps its own answer). */
export function applyVerdict(
  output: TurnResult,
  run: Workflow,
  objective: string,
  verdict: CompletionVerdict,
  verificationStarted: number,
  notRun: Set<string>,
): void {
  count(run.metrics, "verifying_ms", Date.now() - verificationStarted);
  run.completion = verdict;
  if (verdict.status !== "succeeded") {
    run.state = "suspended";
    run.reason = `${verdict.status}: ${verdict.remaining.join("; ")}`;
    const readOnly =
      output.calledTools.every((name) =>
        [
          "get_weather",
          "get_news",
          "web_search",
          "read_webpage",
          "read_file",
          "list_directory",
          "get_time",
          "get_day",
          LOAD_TOOLS,
        ].includes(name),
      ) &&
      !/\b(send|save|publish|post|email|share|forward|call|dial|open|close|launch|delete|remember|forget|remind|alarm|timer|calendar|install|download|upload)\b|\b(create|make|write|edit|update)\s+(?:(a|an|the|my|this)\s+)?(file|folder|document|workbook)\b/i.test(
        objective,
      );
    const ownWords = readOnly && !!output.reply.trim();
    // No review ran: every step's own receipt says what's unconfirmed.
    const marked =
      !ownWords && verdict.remaining.length === 1 && verdict.remaining[0] === EARLIER_UNVERIFIED;
    output.reply =
      (ownWords
        ? output.reply
        : partialReply(output.toolResults, !marked || neverRan(output, notRun).length > 0)) +
      (marked
        ? ""
        : verdict.remaining.length
          ? ` Still unconfirmed: ${verdict.remaining.join("; ")}`
          : " Completion could not be verified.");
  }
}

/** The workflow's final state, the turn's status and, when a receipt or STOP says
 *  otherwise, its reply. */
export function settleTurn(
  output: TurnResult,
  run: Workflow,
  objective: string,
  scopedDeps: ScopedDeps,
  notRun: Set<string>,
): void {
  if (output.calledTools.length && !run.results.length) {
    run.state = "suspended";
    run.reason = "No requested tool call passed validation and execution.";
    if (claimedWithoutActing(objective, output.reply, false))
      output.reply = "No action was executed. I couldn't confirm that the request was completed.";
  }
  run.state =
    run.state === "suspended" ||
    run.pending ||
    (run.completion ? run.completion.status !== "succeeded" : output.toolResults.some((r) => !r.ok))
      ? "suspended"
      : "succeeded";
  // A tool receipt proves its own action. Objective review proves the user's task.
  // Never let final model wording promote a failed or denied action.
  const single = run.results.length === 1 ? run.results[0] : undefined;
  // Its own words, and that the rest didn't run: "set an alarm and text Mum" from
  // WhatsApp, which can't send messages, answered with the alarm alone (2026-12-04).
  if (!run.completion && single && !single.ok)
    output.reply =
      single.summary +
      (neverRan(output, notRun).length ? " The rest of that request didn't run." : "");
  output.status =
    run.completion?.status ??
    (single && (run.state === "succeeded" || !single.ok)
      ? single.status
      : run.state === "succeeded"
        ? "succeeded"
        : "unverified");
  run.outcome = output.status;
  if (scopedDeps.shouldStopPhoneTask() || output.toolResults.some((r) => r.error === "cancelled")) {
    run.state = "suspended";
    run.outcome = "cancelled";
    run.reason = "Stopped by the user. Already-started actions must be checked before retrying.";
    output.status = "unverified";
    if (!output.toolResults.some((r) => r.error === "cancelled")) output.reply = "Stopped.";
  }
}
