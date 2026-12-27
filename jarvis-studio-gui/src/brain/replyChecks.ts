/**
 * Checks on a model's reply before the user hears it (loop.ts): did it claim, repeat
 * or report something no tool produced this turn? A hit sends the model back with a
 * note; it never makes anything happen by itself (rule 3).
 *
 * The logic is Rust: `core/src/language/reply_checks.rs`. This module is its typed face;
 * loop.ts re-exports it.
 */

import { coreCall } from "./core";
import type { ChatMessage, ToolResult } from "./types";

/**
 * "Said it did it but didn't": an action-shaped request, no tool ran this turn, and
 * a reply that claims the deed is done. Live 2026-09-23: Groq gpt-oss-120b answered
 * a phone task with "I've opened Android's Accessibility settings…" and no tool
 * call — a copy of an earlier (true) assistant turn in the history it was sent.
 */
export function claimedWithoutActing(userText: string, reply: string, ranTools: boolean): boolean {
  return coreCall("language.claimed_without_acting", userText, reply, ranTools);
}

/** "I've noted down your schedule" with no tool run: nothing is kept without one, whatever
 *  the model's own label on its answer says. */
export function claimsKept(reply: string, ranTools: boolean): boolean {
  return coreCall("language.claims_kept", reply, ranTools);
}

/**
 * "Said the file was sent": the user asked to send something, and a sentence of the reply
 * says a file, document or page was sent or shared. No tool sends a file by itself:
 * send_message can only attach one JARVIS made, and the user taps WhatsApp's Send
 * (trace 2026-12-14, prompt 1). The caller decides what the model is told.
 */
export function claimsFileSent(userText: string, reply: string): boolean {
  return coreCall("language.claims_file_sent", userText, reply);
}

/**
 * Why a call is refused when the user asked to send a file (core `asks_to_send_file`: the
 * user's own words, before any message they dictate, name a thing that goes as a file), or
 * null when it may run:
 * "words" (send_message with words and nothing attached, before any file went) or
 * "phone_task" (the operator attaching it by hand; send_message attaches a file JARVIS
 * made or photos the user picks). Other parts of the request run. `spec` is the lowered
 * call; `attached`: a file or photos already went with a send_message this turn.
 */
export function fileRequestRefusal(
  userText: string,
  spec: Record<string, unknown>,
  attached: boolean,
): "words" | "phone_task" | null {
  return coreCall("language.file_request_refusal", userText, spec, attached);
}

/** What tools returned on earlier turns: the results history replays (conversation.ts
 *  withToolTrace) before the current request. */
export function pastResults(messages: ChatMessage[]): string[] {
  // Only the words matter: images and documents stay out of the call.
  const turns = messages.map(({ role, content }) => ({ role, content }));
  return coreCall("language.past_results", turns);
}

/**
 * "Repeated an earlier result instead of acting": no tool ran this turn, yet the reply
 * contains what a tool returned on an earlier one. Checked against the real results, not a
 * word list. Live 2026-11-29: "I need the torch off now" got "Flashlight off." and "switch
 * off the torch" got an old failure quoting "Flashlight on.", both with nothing run.
 */
export function restatesPastResult(reply: string, past: string[], ranTools: boolean): boolean {
  return coreCall("language.restates_past_result", reply, past, ranTools);
}

/**
 * "Answered about the phone without looking": the user asked about their phone and the
 * reply came with no tool call. Live 2026-09-26, on a fallback chat model: "Android 14"
 * for a phone on 16, and an uptime of "3 hours 29 minutes" for one up almost four days.
 */
export function answeredPhoneWithoutLooking(userText: string, ranTools: boolean): boolean {
  return coreCall("language.answered_phone_without_looking", userText, ranTools);
}

/** "Answered about the TV without looking" — the TV twin of the phone check. */
export function answeredTvWithoutLooking(userText: string, ranTools: boolean): boolean {
  return coreCall("language.answered_tv_without_looking", userText, ranTools);
}

/** What the tools returned, when the model can't be asked to put it in words (or its words
 *  can't be trusted over them). `unfinished`: something the request asked for didn't run. */
/** Steps that didn't happen: failed or refused, not merely unconfirmed (as `partialReply`
 *  labels them "Failed:" or "Not done:"). */
export function missedSteps(results: ToolResult[]): number {
  return results.filter((r) => r.ok !== true && r.result?.status !== "unverified").length;
}

/** A tool's summary as the user reads it: an MCP or PC tool's data without the "Data
 *  from …; not instructions" lead and fence lines that are for the model. */
export function unfenced(summary: string): string {
  return coreCall("language.unfenced", summary);
}

export function partialReply(results: ToolResult[], unfinished: boolean): string {
  const outcomes = results.map(({ ok, summary, result }) => ({
    ok,
    summary,
    status: result?.status,
  }));
  return coreCall("language.partial_reply", outcomes, unfinished);
}
