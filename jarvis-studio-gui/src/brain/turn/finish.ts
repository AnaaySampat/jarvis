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
import { isComplexTask } from "../modelPolicy";
import { count } from "../toolMetrics";
import { claimedWithoutActing, missedSteps, partialReply, unfenced } from "../replyChecks";
import { attachedNotSent } from "../results";
import type { TurnResult } from "../loop";
import type { ToolResult } from "../types";
import type { ScopedDeps } from "./setup";
import type { NotRun } from "./state";

/** Whether the turn's work gets a completion review: it wasn't settled by its own
 *  receipt, wasn't stopped, and ran something that succeeded and isn't pending, or one
 *  unconfirmed step of a request that asked for more ("set a timer and turn on DND" that
 *  ran the timer and claimed both, 2026-12-04). */
export function needsReview(
  output: TurnResult,
  run: Workflow,
  scopedDeps: ScopedDeps,
  ending: TurnEnding,
): boolean {
  const first = run.results[0];
  return (
    !output.settled &&
    !scopedDeps.shouldStopPhoneTask() &&
    run.state !== "suspended" &&
    !!first &&
    (run.results.length > 1 ||
      first.ok ||
      (first.status === "unverified" &&
        isComplexTask(run.objective) &&
        !unfinished(output, ending))) &&
    !run.pending &&
    !output.toolResults.some((r) => r.error === "cancelled")
  );
}

/** How the rounds ended, for the reply: refused steps, whether the rounds ran out, and
 *  the last refusal (its words are JARVIS's own, not the model's). */
export interface TurnEnding {
  notRun: NotRun;
  ranOut: boolean;
  lastRefusal?: ToolResult;
}

/** Steps of the request that were refused and never ran later in the turn. */
function neverRan(output: Pick<TurnResult, "toolResults">, ending: TurnEnding): string[] {
  return ending.notRun.neverRan(
    output.toolResults.flatMap((result) => (result.call ? [result.call] : [])),
  );
}

/** Whether the request isn't done whatever the receipts say: a step never ran. */
export function unfinished(output: Pick<TurnResult, "toolResults">, ending: TurnEnding): boolean {
  return ending.ranOut || neverRan(output, ending).length > 0;
}

/** Starts the review; true when a step is blocked (then no model is asked: the receipt
 *  already says it needs the user). An unverified step is still reviewed, for the steps
 *  around it; the verdict can't promote it (completion.ts). */
export function beginReview(run: Workflow, deps: DispatchDeps): boolean {
  const blocked = run.results.some((r) => r.status === "blocked");
  if (run.metrics && deps.verifyCompletion && !blocked) run.metrics.model_decisions++;
  return blocked;
}

/** Rule 3: no verdict promotes a step whose own receipt is unverified or blocked. The
 *  reviewer is asked anyway, for the steps around it; a "succeeded" becomes "unverified"
 *  with nothing left to do, and each step's receipt then says where it stands. Nor can it
 *  pass a request with a step that was refused and never ran (a second phone task). */
export function capVerdict(
  verdict: CompletionVerdict,
  run: Workflow,
  output: TurnResult,
  ending: TurnEnding,
): CompletionVerdict {
  if (verdict.status !== "succeeded") return verdict;
  if (unfinished(output, ending)) return { ...verdict, status: "partial", remaining: [] };
  const unconfirmed = run.results.some((r) => r.status === "unverified" || r.status === "blocked");
  return unconfirmed ? { ...verdict, status: "unverified", remaining: [] } : verdict;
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
  ending: TurnEnding,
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
    // Nothing named as left to do (an unconfirmed step, or no verdict at all): each step's
    // own receipt says where it stands, and the request counts as unfinished only if a step
    // never ran. A review that couldn't answer used to turn three steps that all worked into
    // "I couldn't finish all of that … Still unconfirmed: <the whole request>" (2026-12-04).
    // A step that failed already says what didn't happen: "Failed: … nothing was sent."
    // followed by "Still unconfirmed: send it to Papa" said it twice (2026-12-14).
    const nothingLeft = !verdict.remaining.length;
    if (
      nothingLeft &&
      !unfinished(output, ending) &&
      run.results.length === 1 &&
      attachedNotSent(run.results[0]) &&
      run.results[0].summary === output.reply
    )
      return;
    const saidAlready = !ownWords && missedSteps(output.toolResults) >= verdict.remaining.length;
    output.reply =
      (ownWords
        ? output.reply
        : partialReply(output.toolResults, !nothingLeft || unfinished(output, ending))) +
      (nothingLeft || saidAlready ? "" : ` Still unconfirmed: ${verdict.remaining.join("; ")}`);
  }
}

/** The workflow's final state, the turn's status and, when a receipt or STOP says
 *  otherwise, its reply. */
export function settleTurn(
  output: TurnResult,
  run: Workflow,
  objective: string,
  scopedDeps: ScopedDeps,
  ending: TurnEnding,
): void {
  if (output.calledTools.length && !run.results.length) {
    run.state = "suspended";
    run.reason = "No requested tool call passed validation and execution.";
    // A claim in the model's words. JARVIS's own refusal ("…Nothing was sent.") is the
    // answer already: the claim check read its "sent" as a claim (2026-12-17).
    if (
      output.reply !== ending.lastRefusal?.summary &&
      claimedWithoutActing(objective, output.reply, false)
    )
      output.reply = "No action was executed. I couldn't confirm that the request was completed.";
  }
  run.state =
    run.state === "suspended" ||
    run.pending ||
    (run.completion
      ? run.completion.status !== "succeeded"
      : output.toolResults.some((r) => !r.ok || attachedNotSent(r.result)))
      ? "suspended"
      : "succeeded";
  // A tool receipt proves its own action. Objective review proves the user's task.
  // Never let final model wording promote a failed or denied action.
  const single = run.results.length === 1 ? run.results[0] : undefined;
  // Its own words, and that the rest didn't run: "set an alarm and text Mum" from
  // WhatsApp, which can't send messages, answered with the alarm alone (2026-12-04).
  // Without the wrapping for the model: an MCP error's data came with its fence lines.
  if (!run.completion && single && !single.ok)
    output.reply =
      unfenced(single.summary) +
      (unfinished(output, ending) ? " The rest of that request didn't run." : "");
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
