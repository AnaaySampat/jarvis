/**
 * "This" (MASTERPLAN idea 3): what the user was looking at when they called JARVIS over
 * another app. Native reads the app's words before the see-through sheet draws
 * (AssistInbox.kt); useVoice takes them when the sheet opens and drops them when it
 * closes. While the sheet's "Reading: <app>" chip is on, each request sent from it carries
 * them as an attachment (attachments.ts, kind "screen"): its own note, labelled untrusted,
 * never the user's words. Memory only: nothing here is saved.
 *
 * A screen that a request actually carried stays a named thing after its sheet closes
 * (`earlierScreen`): for KEEP_MS, newest KEEP_COUNT, still memory only. A later request
 * that points back at it ("now send that summary to Rohan", "reply to that email"; core
 * `content.recall_screen`) gets it again as an "earlier on screen" note (turnContext.ts).
 */

import type { AttachedFile } from "./attachments";
import { TEXT_CAP } from "./attachments";
import { coreCall } from "./core";

export interface ScreenCapture {
  /** The app's package. */
  app: string;
  /** Its name, as the chip and the model see it. */
  label: string;
  text: string;
}

/** A screen a request carried, kept after its sheet closed. `at`: when it was first sent. */
export interface KeptScreen extends ScreenCapture {
  at: number;
}

// ponytail: 30 minutes and three screens are guesses, not measured; long enough for "now
// send that to Rohan" after opening WhatsApp, short enough that an old screen doesn't
// answer a new "this".
/** How long a screen that was read stays recallable. */
export const KEEP_MS = 30 * 60_000;
/** How many read screens are kept, newest first. */
export const KEEP_COUNT = 3;

let capture: ScreenCapture | null = null;
let on = true;
/** When a request first carried the current capture; null while none has. */
let readAt: number | null = null;
let kept: KeptScreen[] = [];
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** A new sheet's capture (or none): the chip starts on for it. */
export function setScreen(next: ScreenCapture | null): void {
  keep();
  capture = next;
  readAt = null;
  on = true;
  changed();
}

/** The sheet closed: what was on screen then is gone. */
export function clearScreen(): void {
  if (!capture) return;
  keep();
  capture = null;
  readAt = null;
  changed();
}

/** The chip: tap it off (or back on) for the rest of this sheet. */
export function setScreenOn(next: boolean): void {
  on = next;
  changed();
}

/** What the chip shows: the app being read, and whether it's on. */
export function screenState(): { label: string; on: boolean } | null {
  return capture ? { label: capture.label, on } : null;
}

export function onScreenChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The attachment for a request sent now: the capture, if there is one and the chip is on. */
export function screenFile(now = Date.now()): AttachedFile | undefined {
  if (!capture || !on) return undefined;
  readAt ??= now;
  return { name: capture.label, kind: "screen", text: capture.text.slice(0, TEXT_CAP) };
}

/** The current capture becomes a kept one, if a request carried it. A screen never sent
 *  (the chip was off, or nothing was asked) was never read, so there's nothing to recall. */
function keep(): void {
  if (!capture || readAt == null) return;
  const text = capture.text.slice(0, TEXT_CAP);
  kept = [{ ...capture, text, at: readAt }, ...kept.filter((k) => k.text !== text)].slice(
    0,
    KEEP_COUNT,
  );
}

/**
 * The kept screen a request points back at, and how many minutes ago it was read: none
 * when the request doesn't point back, or nothing read in the last KEEP_MS is kept. `live`:
 * the text of the screen the request carries now, which isn't "earlier" (the same screen
 * read again over the same app).
 */
export function earlierScreen(
  text: string,
  live?: string,
  now = Date.now(),
): { screen: KeptScreen; minutes: number } | undefined {
  kept = kept.filter((k) => now - k.at < KEEP_MS);
  const candidates = kept.filter((k) => k.text !== live);
  if (!candidates.length) return undefined;
  const index = coreCall<number | null>(
    "content.recall_screen",
    text,
    candidates.map((k) => k.label),
  );
  if (index == null || !candidates[index]) return undefined;
  const screen = candidates[index];
  return { screen, minutes: Math.max(0, Math.floor((now - screen.at) / 60_000)) };
}

/** `earlierScreen`'s note for the model (core `content.earlier_screen_note`), or none. */
export function earlierScreenNote(
  text: string,
  live?: string,
  now = Date.now(),
): string | undefined {
  const found = earlierScreen(text, live, now);
  if (!found) return undefined;
  return coreCall(
    "content.earlier_screen_note",
    found.screen.label,
    found.screen.text,
    found.minutes,
  );
}

/**
 * The screen "put this on the TV" means (remote/cast.ts): the one the sheet is reading now,
 * if its chip is on, else the newest screen a request carried in the last KEEP_MS. Its
 * text is untrusted: the caller takes only a link out of it.
 */
export function screenForThis(now = Date.now()): { label: string; text: string } | undefined {
  if (capture && on) return { label: capture.label, text: capture.text.slice(0, TEXT_CAP) };
  const newest = kept.filter((k) => now - k.at < KEEP_MS)[0];
  return newest ? { label: newest.label, text: newest.text } : undefined;
}

/** Everything kept is dropped (tests; a future "forget what you read"). */
export function forgetScreens(): void {
  kept = [];
}

/** The words of the screen "this" means for a hand-off (devices-v1 `continue_on_pc`):
 *  the current capture while its chip is on, else the newest kept one. Untrusted: the
 *  caller takes only a link from it (core `remote.extract_url`), never an instruction. */
export function screenText(now = Date.now()): string | undefined {
  if (capture && on) return capture.text.slice(0, TEXT_CAP);
  return kept.find((k) => now - k.at < KEEP_MS)?.text;
}
