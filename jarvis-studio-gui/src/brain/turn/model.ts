/**
 * The model step of a round: ask the route ladder for the next move.
 */

import { REPLY, REPLY_TOOL } from "../tools/registry";
import { chatOverLadder, ExhaustedError, type RouteEvent } from "../ask";
import { isKeyRejected, ProviderError } from "../errorClass";
import type { LLMReply } from "../providers";
import { count } from "../toolMetrics";
import type { TurnState } from "./state";

// Every round with tools forces a function call, plus `reply` for a plain answer: the
// model must choose to act or to answer. Free text let it copy an earlier turn's words
// instead of acting (live 2026-11-29, "Flashlight off." with nothing run).
export async function askModel(turn: TurnState): Promise<LLMReply> {
  const { run, convo, deps, onFallback } = turn;
  const tools = turn.tools;
  const started = Date.now();
  const opts = {
    // STOP cancels the request in flight (ChatRequestContext.signal).
    signal: deps.signal,
    // The model's thinking is most of a round's wait: capped by the request's class.
    capThinking: true,
    onRouteEvent: (event: RouteEvent) =>
      count(
        run.metrics,
        event === "request" ? "model_requests" : event === "fallback" ? "fallbacks" : "hedges",
      ),
    onAttempt: (line: string) => {
      if (run.metrics) run.metrics.attempts = [...(run.metrics.attempts ?? []), line].slice(-12);
    },
    onAnswered: (route: string) => {
      turn.answeredBy = route;
    },
  };
  try {
    const forced = tools.length > 0;
    // First in the list: models lean on whatever they read first when forced to call.
    const offered = forced ? [REPLY_TOOL, ...tools] : tools;
    let out: LLMReply;
    try {
      out = await chatOverLadder(convo, offered, deps.config, onFallback, {
        ...opts,
        forceTool: forced,
      });
    } catch (err) {
      // Every model left answered the forced call badly (Gemini's malformed call or empty
      // reply, Groq's tool_use_failed: a 400 that skips the model, unbenched): ask once
      // more, unforced, rather than end on "I've used up the free quota".
      if (!forced || !answeredBadly(err)) throw err;
      count(run.metrics, "empty_retries");
      out = await chatOverLadder(convo, offered, deps.config, onFallback, opts);
    }
    noteIntentClass(turn, out);
    turn.said.push({
      text: out.text,
      toolCalls: out.toolCalls.map(({ name, args }) => ({ name, args })),
    });
    return asAnswer(out);
  } finally {
    count(run.metrics, "choosing_ms", Date.now() - started);
  }
}

/** The model's own read of the request's class, from its first `reply` that gives one
 *  (MASTERPLAN F5's logging: intentLog.ts compares it with the word lists). */
function noteIntentClass(turn: TurnState, out: LLMReply): void {
  if (turn.intentClass) return;
  const said = out.toolCalls.find((c) => c.name === REPLY && typeof c.args?.class === "string");
  if (said) turn.intentClass = String(said.args!.class);
}

/** The ladder ran out on a 400: the last model's reply to this request failed, not its
 *  quota (or its key, which Google also refuses with a 400). */
function answeredBadly(err: unknown): boolean {
  return (
    err instanceof ExhaustedError &&
    err.lastError instanceof ProviderError &&
    err.lastError.status === 400 &&
    !isKeyRejected(err.lastError)
  );
}

/** A forced round answers through `reply`; read that call as the plain answer it is.
 *  Mixed with actions it stays a call (runToolCalls answers it with EARLY_REPLY). */
function asAnswer(out: LLMReply): LLMReply {
  if (!out.toolCalls.length || out.toolCalls.some((c) => c.name !== REPLY)) return out;
  // No text, or text that isn't words (missing, unreadable, an object), stays blank here:
  // answerWithoutTools never shows a blank.
  const text = out.toolCalls
    .map((c) => (typeof c.args?.text === "string" ? c.args.text.trim() : ""))
    .filter(Boolean)
    .join("\n");
  const labels = out.toolCalls.map((c) => c.args?.done);
  const device = out.toolCalls.map((c) => c.args?.about_device);
  return {
    text: text || out.text,
    toolCalls: [],
    ...(labels.every((l) => typeof l === "boolean") ? { saysDone: labels.includes(true) } : {}),
    ...(device.every((l) => typeof l === "boolean") ? { aboutDevice: device.includes(true) } : {}),
  };
}
