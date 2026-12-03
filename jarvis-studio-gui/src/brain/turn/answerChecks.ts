/**
 * A round that called no tool: check the answer before it is spoken (replyChecks.ts
 * decides), and give the model one silent recheck round when it claimed or stated
 * something no tool gave it this turn.
 */

import type { LLMReply } from "../providers";
import { count } from "../toolMetrics";
import {
  answeredPhoneWithoutLooking,
  answeredTvWithoutLooking,
  claimedWithoutActing,
  restatesPastResult,
} from "../replyChecks";
import type { TurnResult } from "../loop";
import type { TurnState } from "./state";

const CLAIM_CHECK_NOTE =
  "(Automatic check, not from the user.) Your reply said something was done, but you " +
  "called no tool in this turn, so nothing has happened. If the request needs an " +
  "action, call the right tool now. Otherwise answer without saying you did anything.";

const NO_ATTEMPT_NOTE =
  "(Automatic check, not from the user.) You called no tool in this turn, so nothing was " +
  "tried: that wording describes an earlier request, not this one. If this request needs an " +
  "action, call the right tool now. Otherwise answer it plainly.";

const TV_CHECK_NOTE =
  "(Automatic check, not from the user.) The user asked about their TV, but you called no " +
  "tool in this turn, so your reply didn't come from the TV. Call tv_control now: status for " +
  "what's playing, look to see the screen, or the action they asked for. Otherwise answer " +
  "again without stating anything about the TV you haven't read.";

const PHONE_CHECK_NOTE =
  "(Automatic check, not from the user.) The user asked about their phone, but you called " +
  "no tool in this turn, so your reply didn't come from the phone. If the answer depends on " +
  "what is on the phone right now (a setting, a value, what an app shows) or asks you to do " +
  "something there, call the matching phone tool now (device_control, send_message, " +
  "read_notifications, … or phone_task). Otherwise answer again without stating any phone " +
  "value you haven't read.";

/** The turn's answer for a reply with no tool calls, or "recheck" when the model gets one
 *  more round (the check note is already in the conversation). */
export function answerWithoutTools(turn: TurnState, reply: LLMReply): TurnResult | "recheck" {
  const { run, toolResults, calledTools, userText, past, tvOffered, convo } = turn;
  // One silent recovery round, as main.py did: the claim is never spoken, and the
  // model gets to either make the call it skipped or answer honestly.
  const ranTools = toolResults.length > 0;
  // An answer through `reply` carries the model's own "done" label: a claim with no
  // receipt this turn. Word matching is only the fallback for free text (a provider
  // that can't be forced).
  const claimed =
    reply.saysDone === undefined
      ? claimedWithoutActing(userText, reply.text, ranTools)
      : reply.saysDone && !ranTools;
  // A copy of an earlier tool result is the more specific diagnosis (it is checked
  // against real results), so it goes first when a reply is both.
  const note = turn.claimChecked
    ? null
    : restatesPastResult(reply.text, past, ranTools)
      ? NO_ATTEMPT_NOTE
      : claimed
        ? CLAIM_CHECK_NOTE
        : answeredPhoneWithoutLooking(userText, ranTools)
          ? PHONE_CHECK_NOTE
          : tvOffered && answeredTvWithoutLooking(userText, ranTools)
            ? TV_CHECK_NOTE
            : null;
  if (note) {
    turn.claimChecked = true;
    count(run.metrics, "rechecks");
    console.warn("[turn] reply made no tool call where one was due — rechecking");
    convo.push({ role: "assistant", content: reply.text });
    convo.push({ role: "user", content: note });
    return "recheck";
  }
  if (
    turn.claimChecked &&
    (claimed ||
      answeredPhoneWithoutLooking(userText, ranTools) ||
      (tvOffered && answeredTvWithoutLooking(userText, ranTools)))
  ) {
    run.reason = "The assistant claimed an action without an execution result.";
    run.state = "suspended";
    return {
      reply: "I couldn't confirm that anything was done. Please check before retrying.",
      toolResults,
      calledTools,
    };
  }
  // Nothing ran and a call was refused: a "Done." would be false, so the refusal is the
  // answer. An answer the model marked as claiming nothing, whose words claim nothing
  // either ("I can't order food, but I can open Swiggy"), is still its answer: the
  // refusal's own words are for the model ("Correct the call using…").
  const answersWithoutClaiming =
    reply.saysDone === false && !claimedWithoutActing(userText, reply.text, false);
  return {
    reply:
      !ranTools && turn.lastRefusal && !answersWithoutClaiming
        ? turn.lastRefusal.summary
        : reply.text,
    toolResults,
    calledTools,
  };
}
