/**
 * Running one screened call through the single dispatcher (tools/dispatch.ts): the effect's
 * journal key and repeat check, overlapping independent reads, the intent committed before
 * any side effect, and the receipt recorded before anything else consumes it.
 */

import type { ActionSpec, ToolResult } from "../types";
import { toSpec } from "../tools/registry";
import { validateToolCall } from "../tools/validation";
import {
  hasSideEffect,
  operationKey,
  repeatableStep,
  setsAbsoluteState,
} from "../tools/operations";
import { dispatch } from "../tools/dispatch";
import { agentResult, attachedNotSent } from "../results";
import type { Workflow } from "../workflow";
import { count } from "../toolMetrics";
import { parallelRead, TOOL_CALL_LIMIT } from "../orchestration";
import { toolActivity, emitToolActivity } from "../toolActivity";
import type { TurnResult } from "../loop";
import {
  actedAndFailed,
  callSig,
  unverifiedEffect,
  type ActivityEntry,
  type RoundState,
  type TurnState,
} from "./state";

type Operation = NonNullable<Workflow["operations"]>[number];

/** The chat row for a call, announced as queued the first time it is asked for. */
export function announce(turn: TurnState, round: RoundState, index: number): ActivityEntry {
  let entry = round.activities.get(index);
  if (!entry) {
    const next = round.reply.toolCalls[index];
    entry = { context: toolActivity(next.name, next.args), started: Date.now() };
    round.activities.set(index, entry);
    emitToolActivity(turn.deps.onToolActivity, entry.context, "queued");
  }
  return entry;
}

/** Run a screened call, as the spec it was lowered to (calls.ts `screenCall`). The call's
 *  receipt (`dispatched` when this call awaited the dispatcher), or the turn's end (STOP
 *  before the effect, or the task cancelled by STOP). */
export async function executeCall(
  turn: TurnState,
  round: RoundState,
  callIndex: number,
  spec: ActionSpec,
  activity: ActivityEntry,
): Promise<{ result: ToolResult; dispatched?: true } | { end: TurnResult }> {
  const { deps, run, journal, toolResults, calledTools } = turn;
  const { reply, startedReads } = round;
  const call = reply.toolCalls[callIndex];
  const isPhoneTask = call.name === "phone_task";
  let result: ToolResult;
  const key = hasSideEffect(spec) ? await operationKey(spec) : undefined;
  if (deps.shouldStopPhoneTask?.()) {
    run.state = "suspended";
    return { end: { reply: "Stopped.", toolResults, calledTools } };
  }
  const previous = key && earlierOperation(run, spec, key);
  if (previous) {
    count(run.metrics, "duplicates_prevented");
    const original = run.results.find((r) => r.result_id === previous.resultId);
    result = original?.ok
      ? {
          ok: true,
          summary: `Already completed once in this request; no additional action ran. ${original.summary}`,
          result: {
            ...original,
            summary: `Already completed once; no additional action ran. ${original.summary}`,
          },
        }
      : {
          ok: false,
          error: "duplicate_operation",
          summary: attachedNotSent(original)
            ? `Not run. Already attached once in this request. ${original!.summary}`
            : "Not run: this action was already attempted in this request. Check its existing outcome before retrying; it may already have taken effect.",
        };
    turn.lastRefusal = result;
    return { result };
  }
  const operation: Operation | undefined = key
    ? { id: `${run.id}:${key}:${run.operations?.length ?? 0}`, key, tool: call.name }
    : undefined;
  if (operation) {
    (run.operations ??= []).push(operation);
    turn.effectSpecs.set(operation.id, spec);
  }
  if (!startedReads.has(callIndex) && parallelRead(call.name)) {
    const { batch, reads } = startReadBatch(turn, round, callIndex);
    // Drain the bounded batch even after STOP so every started read keeps its receipt.
    const receipts = await Promise.all(reads);
    recordReadBatch(turn, round, batch, receipts);
  }
  if (!startedReads.has(callIndex)) {
    run.pending = {
      id: operation?.id ?? call.id,
      tool: call.name,
      state: "intent_recorded",
      effect: !!operation,
    };
    run.plan.push(call.name);
    journal.save(run); // commit before the first possible side effect
  }
  const started = Date.now();
  try {
    result = await (startedReads.get(callIndex) ??
      dispatch(spec, {
        ...deps,
        operationId: operation?.id,
        toolActivity: activity.context,
        chosenBy: turn.answeredBy,
      }));
  } finally {
    if (!startedReads.has(callIndex)) count(run.metrics, "executing_ms", Date.now() - started);
  }
  if (!startedReads.has(callIndex))
    result.result = agentResult(result, JSON.stringify(call.args), call.name);
  // Rule 3: the receipt's own verdict wins over the dispatcher's `ok`. An attached file did
  // attach; that it isn't sent stays in its receipt, which the reply and the turn's status read.
  if (!result.result!.ok && result.ok && !attachedNotSent(result.result)) {
    result = {
      ...result,
      ok: false,
      summary: result.result!.summary,
      error: "unverified_success",
    };
  }
  if (!startedReads.has(callIndex)) run.results.push(result.result!);
  if (operation) {
    operation.resultId = result.result!.result_id;
    if (result.nativeOutcomeId) operation.nativeOutcomeId = result.nativeOutcomeId;
  }
  run.pending = null;
  journal.save(run); // commit before another agent/model consumes it
  if (!startedReads.has(callIndex)) {
    result.call = { name: call.name, args: call.args ?? {} };
    toolResults.push(result);
  }
  round.attempted.push(callSig(call.name, call.args));
  if (result.ok) round.successful.push(callSig(call.name, call.args));
  if (result.ok && !hasSideEffect(spec)) turn.observedForContinuation = true;
  if (result.nativeOutcomeId) {
    const id = result.result!.result_id;
    turn.resultActivities.set(id, activity);
    deps.platform?.watchOutcome?.(result.nativeOutcomeId, () => {
      void deps.reconcileActionOutcome?.(id).catch(() => {
        // Keep the saved uncertain receipt when reconciliation/storage is unavailable.
      });
    });
  }
  turn.uncertainEffect = unverifiedEffect(run);
  if (call.name === "check_action_outcome")
    turn.phoneActedAndFailed = Boolean(
      run.operations?.some(
        (op) =>
          op.tool === "phone_task" &&
          toolResults.some((r) => r.result?.result_id === op.resultId && actedAndFailed(r)),
      ),
    );
  if (isPhoneTask && actedAndFailed(result)) turn.phoneActedAndFailed = true;
  if (isPhoneTask && result.ok) turn.completedPhoneTask = result;
  // The user pressed STOP: the turn ends on the task's own words. Another round
  // called it "I wasn't able to complete that task" and offered a retry (TV task,
  // live 2026-10-20).
  if (result.error === "cancelled")
    return { end: { reply: result.summary, toolResults, calledTools } };
  return { result, dispatched: true };
}

/** The effect this call would repeat, if it may not run again: an absolute state only right
 *  after itself; a relative step ("volume up", "next track") only while the last one's
 *  outcome isn't known to be good ("volume up twice" ran once, 2026-12-04); anything else
 *  once per request. */
function earlierOperation(run: Workflow, spec: ActionSpec, key: string): Operation | undefined {
  const operations = run.operations ?? [];
  if (setsAbsoluteState(spec))
    return operations.at(-1)?.key === key ? operations.at(-1) : undefined;
  if (repeatableStep(spec)) {
    const last = [...operations].reverse().find((op) => op.key === key);
    const worked = run.results.find((r) => r.result_id === last?.resultId)?.ok === true;
    return last && !worked ? last : undefined;
  }
  return operations.find((op) => op.key === key);
}

/** Start this call and the contiguous, validated, distinct independent reads after it
 *  (at most three, within the call budget), all at once. */
function startReadBatch(
  turn: TurnState,
  round: RoundState,
  callIndex: number,
): { batch: number[]; reads: Promise<ToolResult>[] } {
  const { deps, run, journal } = turn;
  const { reply, authorized } = round;
  const batch: number[] = [];
  const seen = new Set<string>();
  for (
    let i = callIndex;
    i <
    Math.min(
      reply.toolCalls.length,
      callIndex + 3,
      callIndex + TOOL_CALL_LIMIT - turn.attempted + 1,
    );
    i++
  ) {
    const next = reply.toolCalls[i];
    const signature = callSig(next.name, next.args);
    if (
      !parallelRead(next.name) ||
      validateToolCall(next, authorized) ||
      (deps.onlyTools && !deps.onlyTools.has(next.name)) ||
      seen.has(signature)
    )
      break;
    seen.add(signature);
    batch.push(i);
  }
  for (const i of batch) run.plan.push(reply.toolCalls[i].name);
  journal.save(run);
  if (batch.length > 1) count(run.metrics, "parallel_reads", batch.length);
  const reads = batch.map(async (i) => {
    const next = reply.toolCalls[i];
    const nextActivity = announce(turn, round, i);
    const started = Date.now();
    const receipt: ToolResult = await dispatch(toSpec(next.name, next.args), {
      ...deps,
      toolActivity: nextActivity.context,
      chosenBy: turn.answeredBy,
    }).catch(() => ({
      ok: false,
      error: "read_failed",
      summary: "The read failed. No change was requested.",
    }));
    count(run.metrics, "executing_ms", Date.now() - started);
    return receipt;
  });
  return { batch, reads };
}

/** Every read in the batch gets its receipt recorded, in call order. */
function recordReadBatch(
  turn: TurnState,
  round: RoundState,
  batch: number[],
  receipts: ToolResult[],
): void {
  const { run, journal, toolResults } = turn;
  batch.forEach((i, index) => {
    const next = round.reply.toolCalls[i];
    const receipt = receipts[index];
    receipt.result = agentResult(receipt, JSON.stringify(next.args), next.name);
    receipt.ok = receipt.result.ok;
    receipt.summary = receipt.result.summary;
    run.results.push(receipt.result);
    receipt.call = { name: next.name, args: next.args ?? {} };
    toolResults.push(receipt);
    round.startedReads.set(i, Promise.resolve(receipt));
  });
  journal.save(run);
}
