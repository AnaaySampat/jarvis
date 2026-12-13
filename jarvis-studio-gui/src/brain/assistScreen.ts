/**
 * "This" (MASTERPLAN idea 3): what the user was looking at when they called JARVIS over
 * another app. Native reads the app's words before the see-through sheet draws
 * (AssistInbox.kt); useVoice takes them when the sheet opens and drops them when it
 * closes. While the sheet's "Reading: <app>" chip is on, each request sent from it carries
 * them as an attachment (attachments.ts, kind "screen"): its own note, labelled untrusted,
 * never the user's words. Memory only: nothing here is saved.
 */

import type { AttachedFile } from "./attachments";
import { TEXT_CAP } from "./attachments";

export interface ScreenCapture {
  /** The app's package. */
  app: string;
  /** Its name, as the chip and the model see it. */
  label: string;
  text: string;
}

let capture: ScreenCapture | null = null;
let on = true;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** A new sheet's capture (or none): the chip starts on for it. */
export function setScreen(next: ScreenCapture | null): void {
  capture = next;
  on = true;
  changed();
}

/** The sheet closed: what was on screen then is gone. */
export function clearScreen(): void {
  if (!capture) return;
  capture = null;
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
export function screenFile(): AttachedFile | undefined {
  if (!capture || !on) return undefined;
  return { name: capture.label, kind: "screen", text: capture.text.slice(0, TEXT_CAP) };
}
