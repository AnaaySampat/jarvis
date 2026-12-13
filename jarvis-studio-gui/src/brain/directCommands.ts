/**
 * Complete one-step commands JARVIS runs without asking a model: switches, alarms,
 * timers, volume, "call X", "open X" (for apps on practically every phone), and requests
 * made only of such commands ("turn on the torch and set volume to 40").
 *
 * The logic is Rust: `core/src/language/direct_commands.rs`. This module is its typed face.
 */

import { coreCall } from "./core";
import type { Phrasing } from "./learnedPhrasings";
import type { ResultStatus } from "./results";
import type { ToolCall, ToolResult } from "./types";

/** `tv`: a TV is paired, so music and volume steps are left to the model (they may mean
 *  the TV). `learned`: the confirmed phrasings (learnedPhrasings.ts). */
export interface DirectOptions {
  tv?: boolean;
  learned?: Phrasing[];
}

/**
 * The command a request is, read from its words: each kind of command has its own words
 * (a switch: a subject and on/off; a timer: "timer" and a length), and the request is
 * that command when every other word is filler ("please", "the", "can you", "now"). Any
 * other word ("when I get home", "don't", "in 5 minutes") leaves it to the model. Then a
 * learned phrasing, if one is the request's.
 */
export function directCommand(
  text: string,
  { tv = false, learned = [] }: DirectOptions = {},
): ToolCall | undefined {
  return coreCall<ToolCall | null>("language.direct_command", text, tv, learned) ?? undefined;
}

/**
 * The steps of a request made only of direct commands, in order: two to six joined by
 * "and", "then", a comma, a sentence break, "&", "+", "aur"/"phir"… Undefined when any
 * part isn't one, for a lone command (that is `directCommand`'s) and when "call X" isn't
 * the last step. A switch may lean on the part before it ("turn on the torch and do not
 * disturb", "turn the torch on then off"). Options as for `directCommand`.
 */
export function directChain(
  text: string,
  { tv = false, learned = [] }: DirectOptions = {},
): ToolCall[] | undefined {
  return coreCall<ToolCall[] | null>("language.direct_chain", text, tv, learned) ?? undefined;
}

/** One step of a chain in words ("turn Do Not Disturb on", "set an alarm for 7:30 AM"):
 *  what the step's own journaled run is for. */
export function directStep({ name, args }: ToolCall): string {
  return coreCall("language.direct_step", { name, args });
}

/** Whether a request asks to undo the last change: "undo", "undo that", "put it back",
 *  "change it back", "revert that", with filler only around it (requests/undo.ts). */
export function isUndo(text: string): boolean {
  return coreCall("language.is_undo", text);
}

/** Whether a direct command may run while JARVIS is still busy with another request: a
 *  switch that leaves the screen alone (torch, Do Not Disturb, ringer, volume, brightness,
 *  rotation), a volume level, the time or the day. Never media keys, the lock, a timer or
 *  an alarm (the Clock app comes forward), an app or a call: a phone task may be driving
 *  the screen. */
export function busySafe({ name, args }: ToolCall): boolean {
  return coreCall("language.busy_safe", { name, args });
}

/**
 * The reply to a chain, in its receipts' own words, and its status. `ran`: the results of
 * the steps that ran, in order; `notRun`: the calls STOP kept from running, which the reply
 * names. All succeeded → the receipts as sentences; otherwise each step labelled as the
 * model path labels it ("(unconfirmed)", "(failed)", "(not done)"). The status is
 * "succeeded" only when every step ran and succeeded, otherwise the worst step's.
 */
export function directChainReply(
  ran: ToolResult[],
  notRun: ToolCall[],
): { reply: string; status: ResultStatus } {
  const outcomes = ran.map(({ ok, summary, result }) => ({ ok, summary, status: result?.status }));
  const steps = notRun.map(({ name, args }) => ({ name, args }));
  return coreCall("language.direct_chain_reply", outcomes, steps);
}
