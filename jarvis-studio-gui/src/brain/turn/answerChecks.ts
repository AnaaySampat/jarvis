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
  claimsFileSent,
  partialReply,
  restatesPastResult,
} from "../replyChecks";
import type { ToolResult } from "../types";
import type { TurnResult } from "../loop";
import { unfinished } from "./finish";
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

const DEVICE_CHECK_NOTE =
  "(Automatic check, not from the user.) Your reply states something about the user's phone, " +
  "PC or TV, but you called no tool in this turn, so it didn't come from the device. Call the " +
  "tool that reads it now (a phone tool or phone_task, pc_task, tv_control). Otherwise answer " +
  "again without stating anything about the device you haven't read.";

const FILE_ATTACHED_NOTE =
  "(Automatic check, not from the user.) Your reply says a file was sent, but it was only " +
  "attached: WhatsApp is open with it, and the user still has to tap Send there. Answer " +
  "again and say that, without saying it was sent.";

const FILE_NOT_ATTACHED_NOTE =
  "(Automatic check, not from the user.) Your reply says a file was sent, but no file was " +
  "attached this turn: send_message sent words only, or nothing. Answer again saying " +
  "plainly what did happen. To attach a page, document or code you made, call " +
  "send_message with its artifact id as `file`; nothing else can be attached.";

const BLANK_NOTE =
  "(Automatic check, not from the user.) Your reply had no text, so the user was shown " +
  "nothing. Answer now: call reply with the whole answer in its text. If the request needs an " +
  "action, call the right tool now.";

const NO_ANSWER =
  "I couldn't put an answer together just now, so nothing new was done. Please ask me again.";

/** The answer when the model had none and no tool ran: a refused call's own words (they say
 *  what didn't happen), or that there is no answer. Never counted as done. */
export function noAnswer(turn: TurnState): TurnResult {
  const { run, toolResults, calledTools } = turn;
  run.reason = "The assistant gave no answer.";
  run.state = "suspended";
  return { reply: turn.lastRefusal?.summary ?? NO_ANSWER, toolResults, calledTools };
}

/** A reply with no words in it: a `reply` call whose text was missing, unreadable or empty.
 *  What the tools returned is the answer if any ran (nothing is run or asked again);
 *  otherwise the model gets one silent retry. */
function answerBlank(turn: TurnState): TurnResult | "recheck" {
  const { run, toolResults, calledTools, convo } = turn;
  if (toolResults.length)
    return {
      reply: partialReply(toolResults, unfinished(turn, turn)),
      toolResults,
      calledTools,
    };
  if (turn.blankRetried) return noAnswer(turn);
  turn.blankRetried = true;
  count(run.metrics, "empty_retries");
  console.warn("[turn] reply had no text — asking once more");
  // The note alone: an assistant message with no content is a 400 on Gemini and Mistral.
  convo.push({ role: "user", content: BLANK_NOTE });
  return "recheck";
}

/** The attach steps this turn: send_message results that put a file in a chat. */
function attachedFiles(results: ToolResult[]): ToolResult[] {
  return results.filter(
    (r) =>
      r.call?.name === "send_message" &&
      r.result?.evidence.length &&
      typeof (r.data as { attached?: unknown } | undefined)?.attached === "string",
  );
}

/** Which recheck an unlooked-at device answer gets, if any. The model's own `about_device`
 *  label works in any language; the English words about the request still catch what the
 *  label misses (a free-text answer, or a label that says no). */
function deviceNote(turn: TurnState, reply: LLMReply, ranTools: boolean): string | null {
  if (answeredPhoneWithoutLooking(turn.userText, ranTools)) return PHONE_CHECK_NOTE;
  if (turn.tvOffered && answeredTvWithoutLooking(turn.userText, ranTools)) return TV_CHECK_NOTE;
  return reply.aboutDevice === true && !ranTools ? DEVICE_CHECK_NOTE : null;
}

/** The turn's answer for a reply with no tool calls, or "recheck" when the model gets one
 *  more round (the check note is already in the conversation). */
export function answerWithoutTools(turn: TurnState, reply: LLMReply): TurnResult | "recheck" {
  const { run, toolResults, calledTools, userText, past, convo } = turn;
  if (!reply.text.trim()) return answerBlank(turn);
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
        : deviceNote(turn, reply, ranTools);
  if (note) {
    turn.claimChecked = true;
    count(run.metrics, "rechecks");
    console.warn("[turn] reply made no tool call where one was due — rechecking");
    convo.push({ role: "assistant", content: reply.text });
    convo.push({ role: "user", content: note });
    return "recheck";
  }
  // A file "sent" is never true here (the user taps WhatsApp's Send), so it gets its own
  // recheck, even after tools ran; a second such claim is replaced by what the tools said.
  if (claimsFileSent(userText, reply.text)) {
    const attached = attachedFiles(toolResults);
    if (!turn.fileClaimChecked) {
      turn.fileClaimChecked = true;
      count(run.metrics, "rechecks");
      console.warn("[turn] reply said a file was sent — rechecking");
      convo.push({ role: "assistant", content: reply.text });
      convo.push({
        role: "user",
        content: attached.length ? FILE_ATTACHED_NOTE : FILE_NOT_ATTACHED_NOTE,
      });
      return "recheck";
    }
    return {
      reply: attached.length
        ? attached.map((r) => r.summary).join(" ")
        : "No file went out: nothing was attached this time, and I can only attach a page, document or code I made.",
      toolResults,
      calledTools,
    };
  }
  if (turn.claimChecked && (claimed || deviceNote(turn, reply, ranTools) !== null)) {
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
