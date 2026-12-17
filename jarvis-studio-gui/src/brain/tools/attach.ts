/**
 * What JARVIS says when a file can't go with a message: send_message attaches only a page,
 * document or code JARVIS made, and only on WhatsApp. Shared by the attach step
 * (handlers/comms.ts) and the guard that refuses words sent in place of a file the user
 * asked for (turn/calls.ts), so both say the same thing.
 */

import type { ToolResult } from "../types";

export const ATTACH_ON_WHATSAPP_ONLY = "I can only attach a file on WhatsApp, sir. Nothing was sent.";

export const ATTACH_MADE_ONLY =
  "I can only attach a page, document or code I made, sir; photos and other files on the " +
  "phone can't be attached. Nothing was sent.";

/** For the model: what a file request needs instead of words. */
const ATTACH_HOW =
  "The user asked to send a file, and words never stand in for it. If it is a page, " +
  "document or code you can make, make it with make_artifact (if not made yet), then call " +
  "send_message on WhatsApp with its artifact id in `file`. Otherwise tell the user it " +
  "can't be attached.";

/** The refusal for a words-only send_message when the user asked to send a file. */
export function wordsInsteadOfFile(app: string): ToolResult {
  return app === "whatsapp"
    ? { ok: false, summary: ATTACH_MADE_ONLY, error: "file_not_attachable", note: ATTACH_HOW }
    : { ok: false, summary: ATTACH_ON_WHATSAPP_ONLY, error: "unsupported", note: ATTACH_HOW };
}
