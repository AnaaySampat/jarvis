/**
 * The observe → act loop. One "turn" = the model thinks, optionally calls tools,
 * sees the real results, and produces a final spoken reply.
 *
 * Ports two loops from the Python brain:
 *   - the conversational route loop in `main.py` (single round of tool calls), and
 *   - the multi-step agent loop in `autopilot.py` (the `phone_task`/`pc_task` path),
 *     which adds cycle/loop guards, a redo-guard, and the vision-first operator.
 *
 * Ordinary turns start with three rounds and can earn up to six through new
 * successful steps. Explicit scoped budgets remain exact. Independent reads can
 * overlap in batches of three; effects are sequential. All turns also have a
 * 24-call ceiling and repeat guards, with receipts checkpointed before use.
 *
 * The phases live in `turn/`: setup (the workflow and scoped deps), model (one ask),
 * answerChecks (a reply with no tool call), calls + execute (screening and running tool
 * calls), roundEnd (one-step settling, the round budget, the last answer) and finish (the
 * completion review and final status). Their shared state is one `TurnState` per turn.
 */

import type { ChatMessage, ToolResult } from "./types";
import type { ToolDeclaration } from "./types";
import type { DispatchDeps } from "./tools/dispatch";
import type { ResultStatus } from "./results";
import { registerRecovery } from "./recovery";
import { newTurnState, type ActivityEntry, type TurnState } from "./turn/state";
import { beginWorkflow, scopeDeps } from "./turn/setup";
import { askModel } from "./turn/model";
import { answerWithoutTools } from "./turn/answerChecks";
import { runToolCalls, startToolRound } from "./turn/calls";
import { answerFromResults, extendBudget, settledByReceipt } from "./turn/roundEnd";
import {
  applyVerdict,
  beginReview,
  capVerdict,
  needsReview,
  reviewObserver,
  settleTurn,
} from "./turn/finish";
import { NOT_REVIEWED } from "./completion";
import { groupOf } from "./tools/registry";
import { keepTurn } from "./testCase";

// The reply checks moved to replyChecks.ts (their logic is Rust); importers keep this path.
export {
  answeredPhoneWithoutLooking,
  answeredTvWithoutLooking,
  claimedWithoutActing,
  pastResults,
  partialReply,
  restatesPastResult,
} from "./replyChecks";

export interface TurnResult {
  status?: ResultStatus;
  reply: string;
  toolResults: ToolResult[];
  /** Every tool the model called this turn (load_tools included). */
  calledTools: string[];
  /** Ended on one verified action's own receipt (oneStep.ts): no completion review. */
  settled?: boolean;
  /** What the model made of the request (intentLog.ts): `reply`'s class, and the tool
   *  groups it called from or loaded. Logged only. */
  intent?: { class?: string; groups: string[] };
}

/**
 * Run one user turn to completion. `tools` is the tier-tailored palette; `deps`
 * carries platform+memory+remote (and the config the route ladder is built from).
 *
 * TODO: the summary-incompleteness guard. (No streaming: see providers/index.ts `chat`.)
 */
export async function runTurn(
  messages: ChatMessage[],
  tools: ToolDeclaration[],
  deps: DispatchDeps,
  onFallback?: (msg: string) => void,
  /** The whole palette, when `tools` is this turn's slice of it (turnPalette): what
   *  load_tools can add from. Without it, load_tools isn't on offer. */
  fullTools?: ToolDeclaration[],
): Promise<TurnResult> {
  const { journal, objective, run } = beginWorkflow(messages, deps);
  const executionResults: ToolResult[] = run.results.map((result) => ({
    ok: result.ok,
    summary: result.summary,
    result,
  }));
  const resultActivities = new Map<string, ActivityEntry>();
  const scopedDeps = scopeDeps(
    deps,
    tools,
    fullTools,
    journal,
    run,
    objective,
    executionResults,
    resultActivities,
  );
  registerRecovery(run.id, scopedDeps.reconcileActionOutcome);
  try {
    const turn = newTurnState(
      messages,
      tools,
      scopedDeps,
      onFallback,
      fullTools,
      journal,
      run,
      executionResults,
      resultActivities,
    );
    const output = await runTurnSteps(turn);
    if (needsReview(output, run, scopedDeps, turn)) {
      const blocked = beginReview(run, deps);
      const verificationStarted = Date.now();
      // Blocked, or no reviewer: each step's own receipt says where it stands.
      const verdict = capVerdict(
        !blocked && deps.verifyCompletion
          ? await deps.verifyCompletion(objective, run.results, output.reply, reviewObserver(run))
          : NOT_REVIEWED,
        run,
        output,
        turn,
      );
      applyVerdict(output, run, objective, verdict, verificationStarted, turn);
    }
    settleTurn(output, run, objective, scopedDeps, turn);
    // A continuation's words are JARVIS's own: the turn it continues is the one to keep.
    if (run.state !== "succeeded" && !deps.resumeRun)
      keepTurn(run.id, messages, fullTools ?? tools, turn.said, executionResults);
    output.intent = {
      ...(turn.intentClass ? { class: turn.intentClass } : {}),
      groups: [
        ...new Set([...turn.calledTools.flatMap((name) => groupOf(name) ?? []), ...turn.loaded]),
      ],
    };
    return output;
  } catch (error) {
    run.reason = "Execution interrupted. Inspect completed and pending work before retrying.";
    run.outcome = run.pending ? "unverified" : "failed";
    throw error;
  } finally {
    if (run.state === "running") run.state = "suspended";
    journal.save(run);
  }
}

/** The rounds of one turn: ask the model; check an answer with no tool call; otherwise
 *  screen and run its calls, then settle, extend or go on to the next round. */
async function runTurnSteps(turn: TurnState): Promise<TurnResult> {
  const { deps, run, toolResults, calledTools } = turn;

  for (let round = 0; round < turn.maxRounds; round++) {
    if (deps.shouldStopPhoneTask?.()) {
      run.state = "suspended";
      run.reason = "Stopped by the user.";
      return { reply: "Stopped.", toolResults, calledTools };
    }
    if (run.metrics) run.metrics.model_decisions++;
    let reply: Awaited<ReturnType<typeof askModel>>;
    try {
      reply = await askModel(turn);
    } catch (error) {
      // STOP aborted the call in flight: that's the user's answer, not a failure.
      if (!deps.shouldStopPhoneTask?.()) throw error;
      run.state = "suspended";
      run.reason = "Stopped by the user.";
      return { reply: "Stopped.", toolResults, calledTools };
    }
    const resultsBefore = toolResults.length;
    if (deps.shouldStopPhoneTask?.()) {
      run.state = "suspended";
      return { reply: "Stopped.", toolResults, calledTools };
    }

    if (!reply.toolCalls.length) {
      const answer = answerWithoutTools(turn, reply);
      if (answer === "recheck") continue;
      return answer;
    }

    // The model wants to act. Run each call through the single dispatcher, then
    // feed the REAL results back so the model speaks from truth, not assumption.
    const { round: calls, free } = startToolRound(turn, reply);
    if (free) round--;
    const ended = await runToolCalls(turn, calls);
    if (ended) return ended;
    const settled = settledByReceipt(turn, calls, resultsBefore);
    if (settled) return settled;
    extendBudget(turn, calls, round);
  }

  return answerFromResults(turn);
}
