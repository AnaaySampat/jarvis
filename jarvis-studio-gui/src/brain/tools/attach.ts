/**
 * What JARVIS says when a file can't go with a message: send_message attaches a page,
 * document or code JARVIS made, or photos and videos the user picks in Android's photo
 * picker, and only on WhatsApp. Shared by the attach step (handlers/comms.ts) and the
 * guards that refuse words or a phone task in place of a file the user asked for
 * (turn/calls.ts), so all of them say the same thing.
 */

import type { ToolResult } from "../types";

export const ATTACH_ON_WHATSAPP_ONLY =
  "I can only attach a file on WhatsApp, sir. Nothing was sent.";

export const PHOTOS_ON_WHATSAPP_ONLY =
  "I can only attach photos on WhatsApp, sir. Nothing was sent.";

export const ATTACH_MADE_ONLY =
  "I can attach a page, document or code I made, or photos and videos you pick, sir; " +
  "other files on the phone can't be attached. Nothing was sent.";

/** For the model: what a file request needs instead of words or a phone task. */
const ATTACH_HOW =
  "The user asked to send a file, and words never stand in for it. Photos or videos on " +
  "the phone: call send_message on WhatsApp with pick_photos true, and the user picks them " +
  "in the photo picker. A page, document or code you can make: make it with make_artifact " +
  "(if not made yet), then call send_message on WhatsApp with its artifact id in `file`. " +
  "Anything else can't be attached: say so. Words the user also wants sent go in a " +
  "send_message of their own, after the file's.";

/** The refusal for a words-only send_message when the user asked to send a file. */
export function wordsInsteadOfFile(app: string): ToolResult {
  return app === "whatsapp"
    ? { ok: false, summary: ATTACH_MADE_ONLY, error: "file_not_attachable", note: ATTACH_HOW }
    : { ok: false, summary: ATTACH_ON_WHATSAPP_ONLY, error: "unsupported", note: ATTACH_HOW };
}

/** The refusal for a phone_task when the user asked to send a file: send_message attaches
 *  it behind the send approval; the operator would do it by hand. Nothing ran. */
export const FILE_NOT_BY_PHONE_TASK: ToolResult = {
  ok: false,
  error: "not_offered",
  summary: "Not run: a file or photos go with send_message, not a phone task. Nothing was sent.",
  note: ATTACH_HOW,
};
