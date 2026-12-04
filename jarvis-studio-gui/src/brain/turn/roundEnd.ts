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
import type { TurnResult } from "../loop";
import { askModel } from "./model";
import type { RoundState, TurnState } from "./state";

const FINAL_ANSWER_NOTE =
  "(Automatic note, not from the user.) You have used every tool call this request allows. " +
  "Answer the user now, in plain words, from the tool results above: give whatever they found, " +
  "and say plainly what you couldn't do. Call no tool other than reply.";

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
    only?.ok &&
    only.result?.status === "succeeded" &&
    !isComplexTask(userText) &&
    namesAction(userText, first.name, first.args ?? {})
  )
    return { reply: only.summary, toolResults, calledTools, settled: true };
  return undefined;
}

/** On the last round, one more while new steps keep succeeding (ordinary budgets only). */
export function extendBudget(turn: TurnState, round: RoundState, roundIndex: number): void {
  const { deps, run } = turn;
  if (
    !Number.isFinite(deps.maxToolRounds) &&
    roundIndex === turn.maxRounds - 1 &&
    turn.maxRounds < ADAPTIVE_ROUND_LIMIT &&
    !turn.uncertainEffect &&
    progressing(turn.progressSignatures, round.successful)
  ) {
    turn.maxRounds++;
    count(run.metrics, "budget_extensions");
  }
  turn.progressSignatures.push(...round.successful);
}

// Hit the round cap. The canned "couldn't fully finish" threw away everything the tools
// had found — live 2026-09-26, "read my Chrome screen and search up the time" ended that
// way. One last turn answers from the results; if the model still reaches for a tool (or
// can't be reached), say what the tools returned rather than nothing.
export async function answerFromResults(turn: TurnState): Promise<TurnResult> {
  const { run, toolResults, calledTools } = turn;
  turn.convo.push({ role: "user", content: FINAL_ANSWER_NOTE });
  try {
    if (run.metrics) run.metrics.model_decisions++;
    const last = await askModel(turn);
    if (!last.toolCalls.length && last.text.trim())
      return { reply: last.text, toolResults, calledTools };
    // Still reaching for a step: that one didn't run.
    for (const call of last.toolCalls) if (call.name !== REPLY) turn.notRun.add(call.name);
  } catch {
    // Fall through to the tools' own words.
  }
  return { reply: partialReply(toolResults, true), toolResults, calledTools };
}
