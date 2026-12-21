/**
 * After a round's tool calls: end on one verified action's own receipt, earn another
 * round through progress, or (out of rounds) answer from the results the tools gave.
 */

import { REPLY } from "../tools/registry";
import { isComplexTask } from "../modelPolicy";
import { namesAction } from "../oneStep";
import { count } from "../toolMetrics";
import { ADAPTIVE_ROUND_LIMIT, progressing } from "../orchestration";
import { partialReply } from "../replyChecks";
import { attachedNotSent } from "../results";
import type { TurnResult } from "../loop";
import { noAnswer } from "./answerChecks";
import { askModel } from "./model";
import { unverifiedOperations, type RoundState, type TurnState } from "./state";
import { blocksProgress } from "../tools/operations";

const FINAL_ANSWER_NOTE =
  "(Automatic note, not from the user.) You have used every tool call this request allows. " +
  "Answer the user now, in plain words, from the tool results above: give whatever they found, " +
  "and say plainly what you couldn't do. Call no tool other than reply.";

/** Clock took the request. Android never says more, so this receipt is as final as a
 *  proven one: its words are the answer, and the turn stays unverified. */
const CLOCK_ACCEPTED = "android_clock_intent_accepted";

// The receipt proves the action (rule 3), and when the request names exactly that
// action it is the answer. Another model round only reworded it and the completion
// review re-checked it: two more round trips on every "message Mum" or "turn on the
// torch" (2026-11-29). A compound or vague request, a second call, or anything not
// verified goes the long way, review included. The receipt must be this round's own:
// a rejected call adds nothing to `toolResults`, so an earlier round's success (the
// flashlight, when DND was asked) must never stand in for it. A no-tool recheck round
// before it is fine.
export function settledByReceipt(
  turn: TurnState,
  round: RoundState,
  resultsBefore: number,
): TurnResult | undefined {
  const { deps, toolResults, calledTools, userText } = turn;
  const only = resultsBefore === 0 && toolResults.length === 1 ? toolResults[0] : undefined;
  const acts = round.reply.toolCalls.filter((c) => c.name !== REPLY);
  const first = acts[0];
  if (
    !deps.resumeRun &&
    acts.length === 1 &&
    ((only?.ok && (only.result?.status === "succeeded" || attachedNotSent(only.result))) ||
      only?.verification?.method === CLOCK_ACCEPTED) &&
    !isComplexTask(userText) &&
    namesAction(userText, first.name, first.args ?? {})
  )
    return { reply: only!.summary, toolResults, calledTools, settled: true };
  return undefined;
}

/** On the last round, one more while the request keeps moving (ordinary budgets only): a
 *  new step succeeded, or a new step was tried after earlier ones worked (one failed step
 *  in a chain mustn't cost the steps after it). An unconfirmed alarm doesn't stop it; only
 *  an unconfirmed phone or PC task (or an effect this request can't describe) does, since
 *  after one nothing else may run anyway. Both stopped "alarm, timer, DND, torch, volume"
 *  at three steps (2026-12-04). */
export function extendBudget(turn: TurnState, round: RoundState, roundIndex: number): void {
  const { deps, run } = turn;
  const unconfirmed = unverifiedOperations(run).map((op) => turn.effectSpecs.get(op.id) ?? null);
  const moved = turn.toolResults.some((r) => r.ok) ? round.attempted : [];
  if (
    !Number.isFinite(deps.maxToolRounds) &&
    roundIndex === turn.maxRounds - 1 &&
    turn.maxRounds < ADAPTIVE_ROUND_LIMIT &&
    !(turn.uncertainEffect && blocksProgress(unconfirmed)) &&
    progressing(turn.progressSignatures, [...round.successful, ...moved])
  ) {
    turn.maxRounds++;
    count(run.metrics, "budget_extensions");
  }
  turn.progressSignatures.push(...round.successful, ...round.attempted);
  turn.lastRoundMoved = round.attempted.length > 0;
}

// Hit the round cap. The canned "couldn't fully finish" threw away everything the tools
// had found — live 2026-09-26, "read my Chrome screen and search up the time" ended that
// way. One last turn answers from the results; if the model still reaches for a tool (or
// can't be reached), say what the tools returned rather than nothing.
export async function answerFromResults(turn: TurnState): Promise<TurnResult> {
  const { run, toolResults, calledTools } = turn;
  turn.ranOut = turn.lastRoundMoved;
  turn.convo.push({ role: "user", content: FINAL_ANSWER_NOTE });
  try {
    if (run.metrics) run.metrics.model_decisions++;
    const last = await askModel(turn);
    if (!last.toolCalls.length && last.text.trim())
      return { reply: last.text, toolResults, calledTools };
    // Still reaching for a step: that one didn't run.
    for (const call of last.toolCalls)
      if (call.name !== REPLY) turn.notRun.addCall(call.name, call.args);
  } catch {
    // Fall through to the tools' own words.
  }
  // A blank on the last round, and no words again: "I worked on that" would be untrue.
  if (turn.blankRetried && !toolResults.length) return noAnswer(turn);
  return { reply: partialReply(toolResults, true), toolResults, calledTools };
}
