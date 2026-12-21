/**
 * A round where the model called tools: screen each call (scope, validation, load_tools,
 * the phone-task and continuation guards), run the ones that pass through the single
 * dispatcher (execute.ts), and feed the REAL results back so the model speaks from truth.
 */

import type { ActionSpec, ToolCall, ToolDeclaration, ToolResult } from "../types";
import {
  groupOf,
  LOAD_TOOLS,
  REPLY,
  requestedGroups,
  toSpec,
  turnPalette,
} from "../tools/registry";
import { validateToolCall } from "../tools/validation";
import { hasSideEffect, repeatableStep, repeatsUncertain } from "../tools/operations";
import type { LLMReply } from "../providers";
import { modelToolResult } from "../results";
import { count } from "../toolMetrics";
import { noteTool } from "../proof";
import { TOOL_CALL_LIMIT } from "../orchestration";
import { fileRequestRefusal, partialReply } from "../replyChecks";
import { FILE_NOT_BY_PHONE_TASK, wordsInsteadOfFile } from "../tools/attach";
import { isComplexTask } from "../modelPolicy";
import { finishToolActivity } from "../toolActivity";
import type { TurnResult } from "../loop";
import { announce, executeCall } from "./execute";
import {
  callSig,
  newRound,
  repeatCheck,
  repeatStopReply,
  stuckOnRepeat,
  unverifiedOperations,
  type ActivityEntry,
  type RepeatVerdict,
  type RoundState,
  type TurnState,
} from "./state";

/** Fed back for a call outside a scoped turn's tools (deps.onlyTools), never run. */
const NOT_OFFERED: ToolResult = {
  ok: false,
  error: "not_offered",
  summary:
    "Not run: that tool isn't available for this request. Do it with the tools you have, " +
    "or say plainly that it can't be done from here.",
};

/** Fed back in place of a phone_task that was refused, never run. */
const PHONE_RETRY_REFUSED: ToolResult = {
  ok: false,
  error: "retry_refused",
  summary:
    "Not run. The phone task before this one already acted on the phone and then failed, so " +
    "another one now (even reworded) could repeat what it did — another photo, another message. " +
    "Tell the user what that task did and that it couldn't be confirmed, that this part was NOT " +
    "done, and ask them to check the phone before you try again.",
};

/** Tools that can do anything on a device: one after an unconfirmed effect is a retry. */
const GENERAL = new Set(["phone_task", "pc_task", "pc_screenshot"]);

const EARLY_REPLY =
  "Not shown to the user: it was written before the other calls' results. Answer with " +
  "reply on its own once they are in.";

/** Start a round of tool calls: the model's calls go into the conversation. `free` is a
 *  round spent only on load_tools (and reply), which doesn't count against the cap (up to
 *  `FREE_LOAD_ROUNDS` times a turn). */
export function startToolRound(
  turn: TurnState,
  reply: LLMReply,
): { round: RoundState; free: boolean } {
  turn.convo.push({ role: "assistant", content: reply.text, toolCalls: reply.toolCalls });
  let free = false;
  if (
    turn.freeLoadRounds > 0 &&
    reply.toolCalls.every((c) => c.name === LOAD_TOOLS || c.name === REPLY)
  ) {
    turn.freeLoadRounds--;
    free = true;
  }
  return { round: newRound(turn, reply), free };
}

/** Run each of the round's calls in order. Returns the turn's result when one of them ends
 *  the turn (STOP, the call budget, a cancelled task, a stuck repeat). */
export async function runToolCalls(
  turn: TurnState,
  round: RoundState,
): Promise<TurnResult | undefined> {
  const { reply } = round;
  const { deps, run, toolResults, calledTools } = turn;
  // Calls this round the repeat guard refused, and calls it looked at.
  let refused = 0;
  let guarded = 0;
  let lastRefused = "";
  for (let callIndex = 0; callIndex < reply.toolCalls.length; callIndex++) {
    const call = reply.toolCalls[callIndex];
    if (call.name === REPLY) {
      // Written alongside actions, before their results: never the answer. It still
      // gets its response, so the provider sees one per call.
      turn.convo.push({
        role: "tool",
        toolCallId: call.id,
        toolName: call.name,
        content: JSON.stringify({ ok: false, summary: EARLY_REPLY }),
      });
      continue;
    }
    // STOP may arrive during a model call or the preceding tool in this batch.
    if (deps.shouldStopPhoneTask?.()) {
      run.state = "suspended";
      return { reply: "Stopped.", toolResults, calledTools };
    }
    if (++turn.attempted > TOOL_CALL_LIMIT) {
      run.state = "suspended";
      run.reason = "Tool-call budget reached. Review saved work before continuing.";
      return { reply: partialReply(toolResults, true), toolResults, calledTools };
    }
    count(run.metrics, "proposed_calls");
    const activity = announce(turn, round, callIndex);
    let didDispatch = round.startedReads.has(callIndex);
    calledTools.push(call.name);
    let result: ToolResult;
    let spec: ActionSpec | undefined;
    const palette = [
      ...(turn.fullTools ?? turn.tools),
      ...turn.tools.filter((tool) => tool.name === LOAD_TOOLS),
    ];
    const invalid = validateToolCall(call, palette);
    const verdict =
      call.name === LOAD_TOOLS ? undefined : guardRepeat(turn, call, palette, invalid, didDispatch);
    if (verdict) guarded++;
    let note: string | undefined;
    if (verdict?.action === "note") note = verdict.message;
    const screened: { answer: ToolResult } | { spec: ActionSpec } =
      verdict?.action === "block"
        ? { answer: repeatRefusal(turn, call, verdict.message) }
        : screenCall(turn, call, invalid);
    // Never dispatched, so counted here: a call its model got wrong. `context.tool` and not
    // `call.name`, which can be anything a model wrote.
    if (invalid && call.name !== LOAD_TOOLS && verdict?.action !== "block")
      noteTool(activity.context.tool, "failed", invalid, 0, turn.answeredBy);
    if (verdict?.action === "block") {
      refused++;
      lastRefused = call.name;
    }
    if ("answer" in screened) result = screened.answer;
    else {
      spec = screened.spec;
      const executed = await executeCall(turn, round, callIndex, spec, activity);
      if ("end" in executed) return executed.end;
      result = executed.result;
      didDispatch = executed.dispatched ?? didDispatch;
    }
    const end = recordCall(turn, call, spec, result, activity, didDispatch, note);
    if (end) return end;
  }
  // Every call the guard looked at this round was refused: the model is going in circles
  // and another round won't change that.
  if (refused > 0 && refused === guarded) {
    return { reply: repeatStopReply(lastRefused), toolResults, calledTools };
  }
  return undefined;
}

/** The repeat guard's verdict on one call, its streak kept on the turn. */
function guardRepeat(
  turn: TurnState,
  call: ToolCall,
  palette: ToolDeclaration[],
  invalid: ToolResult | null,
  ran: boolean,
): RepeatVerdict {
  const offered = !turn.deps.onlyTools || turn.deps.onlyTools.has(call.name);
  const declared = palette.some((tool) => tool.name === call.name);
  const repeatable = !invalid && declared && repeatableStep(toSpec(call.name, call.args));
  const verdict = repeatCheck(turn.repeatStreak, {
    name: call.name,
    sig: callSig(call.name, call.args),
    available: offered && declared,
    repeatable,
    ran,
  });
  turn.repeatStreak = verdict.streak;
  return verdict;
}

/** Fed back in place of a call the repeat guard refused: never run. */
function repeatRefusal(turn: TurnState, call: ToolCall, message: string | undefined): ToolResult {
  count(turn.run.metrics, "duplicates_prevented");
  const result: ToolResult = {
    ok: false,
    error: "repeat_limit",
    summary: message ?? "Not run: the same call too many times in a row.",
  };
  turn.lastRefusal = result;
  return result;
}

/** The guards before anything runs. A call that passes them is lowered, once, to the spec
 *  the effect guards, the journal and the dispatcher all read. One that doesn't gets its
 *  answer here instead: a refusal (never run), or load_tools' own answer. */
function screenCall(
  turn: TurnState,
  call: ToolCall,
  invalid: ToolResult | null,
): { answer: ToolResult } | { spec: ActionSpec } {
  const { deps, run } = turn;
  let result: ToolResult;
  if (deps.onlyTools && call.name !== LOAD_TOOLS && !deps.onlyTools.has(call.name)) {
    count(run.metrics, "scope_rejections");
    result = NOT_OFFERED;
    turn.lastRefusal = result;
    turn.notRun.addTool(call.name);
  } else if (invalid) {
    count(run.metrics, "invalid_calls");
    result = invalid;
    turn.lastRefusal = result;
    if (call.name !== LOAD_TOOLS) turn.notRun.addTool(call.name);
  } else if (call.name === LOAD_TOOLS) {
    result = loadTools(turn, call);
  } else {
    const spec = toSpec(call.name, call.args);
    const refused = refuseEffect(turn, call, spec);
    return refused ? { answer: refused } : { spec };
  }
  return { answer: result };
}

/** load_tools' own answer: the groups it names join this turn's palette. Not an action:
 *  nothing is dispatched and it isn't one of toolResults. */
function loadTools(turn: TurnState, call: ToolCall): ToolResult {
  const { fullTools } = turn;
  const groups = requestedGroups(call.args);
  // Without the whole palette, this turn's palette is already all there is.
  if (!fullTools) return { ok: false, summary: "No such group." };
  groups.forEach((g) => turn.loaded.add(g));
  const before = new Set(turn.tools.map((t) => t.name));
  turn.tools = turnPalette(fullTools, new Set([...activeGroups(turn.tools), ...turn.loaded]));
  const added = turn.tools.filter((t) => !before.has(t.name)).map((t) => t.name);
  return groups.length
    ? { ok: true, summary: `Now available: ${added.join(", ") || "already loaded"}.` }
    : { ok: false, summary: "No such group." };
}

/** The guards on what a valid call would do: one phone task per request, no words sent in
 *  place of a file, a read before continuing saved work, and no repeat of an effect whose
 *  outcome is unknown. Undefined means it goes to the dispatcher. */
function refuseEffect(turn: TurnState, call: ToolCall, spec: ActionSpec): ToolResult | undefined {
  const { run } = turn;
  const isPhoneTask = call.name === "phone_task";
  let result: ToolResult;
  if (hasSideEffect(spec)) {
    const declined = turn.toolResults.find(
      (r) =>
        r.error === "approval_denied" &&
        r.call &&
        (r.call.name === "send_message" || r.call.name === "call_contact") &&
        repeatsUncertain([toSpec(r.call.name, r.call.args)], spec),
    );
    if (declined) {
      count(run.metrics, "duplicates_prevented");
      turn.lastRefusal = { ok: false, error: "approval_denied", summary: declined.summary };
      return turn.lastRefusal;
    }
  }
  const fileRefusal = fileRequestRefusal(turn.userText, spec, fileWent(turn));
  if (isPhoneTask && turn.completedPhoneTask) {
    // phone_task owns the whole phone goal. A reworded handoff must not
    // drive the phone again after its verified success (IMEI lookup, 2026-11-08).
    // When the request had another phone part, that part didn't run, and the reply says
    // so: "Bluetooth" after a Wi-Fi task was reported unconfirmed, or as done (2026-12-04).
    count(run.metrics, "duplicates_prevented");
    result = {
      ok: false,
      error: "phone_task_already_completed",
      summary:
        "Not run: one phone task per request, and one already completed. If this goal repeats " +
        "it, use its saved answer and findings; do not reopen apps. If it is another part of " +
        "the request, that part was NOT done: tell the user it didn't run and that they can " +
        `ask for it on its own. Existing result: ${turn.completedPhoneTask.summary}`,
    };
    turn.lastRefusal = result;
    if (isComplexTask(turn.userText)) turn.notRun.addCall(call.name, call.args);
  } else if (isPhoneTask && turn.phoneActedAndFailed) {
    result = PHONE_RETRY_REFUSED; // nothing ran, so it isn't one of toolResults
    turn.lastRefusal = result;
    if (isComplexTask(turn.userText)) turn.notRun.addCall(call.name, call.args);
  } else if (fileRefusal) {
    // The user asked to send a file. Words only are never what was asked, and the card would
    // show them as if they were the file; the operator would attach it by hand, outside the
    // send approval (device run 2026-12-17: "send that page to Papa by SMS" and "send my
    // holiday photos" became a words card and a phone task). Refused before any card.
    count(run.metrics, "invalid_calls");
    result =
      fileRefusal === "words"
        ? wordsInsteadOfFile(String(spec.app ?? "whatsapp"))
        : FILE_NOT_BY_PHONE_TASK;
    turn.lastRefusal = result;
    turn.notRun.addTool(call.name);
  } else if (!turn.observedForContinuation && hasSideEffect(spec)) {
    result = {
      ok: false,
      error: "observe_before_continue",
      summary: "Not run. Inspect current state with a read-only tool before continuing saved work.",
    };
    turn.lastRefusal = result;
    turn.notRun.addTool(call.name);
  } else if (turn.uncertainEffect && repeatsUnconfirmed(turn, spec)) {
    result = {
      ok: false,
      error: "uncertain_previous_effect",
      summary:
        "Not run. An earlier action in this request may already have taken effect, and this could repeat it. Do not retry it through another tool. Report the existing results and ask the user to check before starting a new request. Read-only checks remain available.",
    };
    turn.lastRefusal = result;
    // Refused because a phone or PC task's outcome is unknown, not as a retry of its own.
    if (!GENERAL.has(call.name) && !unverifiedOperations(run).some((op) => op.tool === call.name))
      turn.notRun.addTool(call.name);
  } else return undefined;
  return result;
}

/** A file or photos went with a send_message this turn: attached, or waiting on its
 *  notification for the user's yes. */
function fileWent(turn: TurnState): boolean {
  return turn.toolResults.some(
    (r) =>
      r.call?.name === "send_message" &&
      Boolean(r.call.args.file || r.call.args.pick_photos) &&
      (r.result?.evidence.length || r.error === "approval_parked"),
  );
}

/** An effect that could repeat one this request ran whose outcome is unknown: the same
 *  alarm, a message to the same person, anything after a phone or PC task. Another step
 *  of the request (do not disturb after the alarm) still runs. */
function repeatsUnconfirmed(turn: TurnState, spec: ActionSpec): boolean {
  const unconfirmed = unverifiedOperations(turn.run);
  return (
    unconfirmed.length > 0 &&
    hasSideEffect(spec) &&
    repeatsUncertain(
      unconfirmed.map((op) => turn.effectSpecs.get(op.id) ?? null),
      spec,
    )
  );
}

/** After a call: close its chat row, give the model its result, and stop on a repeat. */
function recordCall(
  turn: TurnState,
  call: ToolCall,
  spec: ActionSpec | undefined,
  result: ToolResult,
  activity: ActivityEntry,
  didDispatch: boolean,
  note?: string,
): TurnResult | undefined {
  if (!didDispatch)
    finishToolActivity(
      turn.deps.onToolActivity,
      activity.context,
      result,
      activity.started,
      call.name === LOAD_TOOLS && !!turn.fullTools && result.ok,
    );
  turn.convo.push({
    role: "tool",
    toolCallId: call.id,
    toolName: call.name,
    content: JSON.stringify({
      ...modelToolResult(result, JSON.stringify(call.args), call.name),
      // Words for the model alone, which the user never sees (ToolResult.note).
      ...(result.note ? { note: result.note } : {}),
      // The repeat guard's word to the model, beside the real result.
      ...(note ? { repeat_note: note } : {}),
    }),
    ...(result.images ? { images: result.images } : {}),
  });

  const sig = callSig(call.name, call.args);
  const resultSig = `${result.ok}:${result.summary}`;
  // "Skip three songs" is the same call with the same "sent" receipt three times over, on
  // purpose: a relative step that worked isn't a loop. The budgets still bound it.
  const repeatable = didDispatch && result.ok && !!spec && repeatableStep(spec);
  if (!repeatable && stuckOnRepeat(turn.callHistory, sig, resultSig)) {
    // Identical call, identical result, back to back — another round won't
    // change the outcome. Degrade gracefully instead of burning the budget.
    return {
      reply:
        "I caught myself repeating the same step with no change, sir — stopping here rather than going in circles.",
      toolResults: turn.toolResults,
      calledTools: turn.calledTools,
    };
  }
  turn.callHistory.push({ sig, resultSig });
  return undefined;
}

/** The groups whose tools a palette already carries. */
function activeGroups(tools: ToolDeclaration[]): string[] {
  return tools.flatMap((t) => groupOf(t.name) ?? []);
}
