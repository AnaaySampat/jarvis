/**
 * WhatsApp on the phone (WhatsAppInbox.kt, useBrain): what to do with one command a
 * listed contact sent. Kept pure so the rules are tested apart from the hook.
 */

import { LINK_CHECK_MS } from "./remote/pc/types";

export type WhatsAppMode = "off" | "pc_off" | "always";

/** How old a command may be and still run: older ones arrived while JARVIS was asleep. */
export const WA_STALE_MS = 15 * 60_000;

export const WA_ASLEEP_REPLY =
  "That came in while JARVIS was asleep on the phone, so I didn't run it. Send it again if you still want it.";

export const WA_UNSURE_REPLY =
  "My PC may have answered that one already, so I didn't run it on the phone. Send it again if you still want it.";

/** How long the link to the PC gets to come up before the PC counts as offline: what a task
 *  asked for right after a start gets too (RemotePC's connectTimeoutMs). */
export const PC_LINK_WAIT_MS = 20_000;
/** RemotePC finds out within this that a link died while JARVIS was paused. */
const PC_LINK_CHECK_MS = LINK_CHECK_MS + 1_000;
/** JS looks every 1.5 s: after a gap longer than this it was paused, or has just started. */
const PAUSED_MS = 6_000;

/**
 * Who answers in mode "pc_off". The PC answers whether the phone is linked to it or not, so
 * a link that isn't up yet, after a start or a pause, doesn't mean it's off: no command is
 * taken until the link is up or has had its time.
 */
export class PcWatch {
  /** Commands sent up to then came while the PC was linked: it may have answered them. */
  upUntil = 0;
  private lookedAt = 0;
  /** JS started or came back then, and the link hasn't been seen to work since; else 0. */
  private backAt = 0;
  /** The link was first seen down then; 0 while it's up. */
  private downAt = 0;

  /** `up`: whether the PC was linked, as JARVIS last knew. Kept over a restart. */
  constructor(public up: boolean) {}

  /** At every look for commands. `pcState` is RemotePC's, "none" with no PC paired. */
  look(pcState: string, now: number): "pc" | "wait" | "phone" {
    // Also when the clock was set back: no wait may last until it has caught up.
    if (now < this.lookedAt || now - this.lookedAt > PAUSED_MS) {
      this.backAt = now;
      this.downAt = 0;
    }
    this.lookedAt = now;
    this.upUntil = Math.min(this.upUntil, now);
    if (pcState === "online") {
      if (!this.downAt && now - this.backAt < PC_LINK_CHECK_MS) return "wait";
      this.up = true;
      this.backAt = 0;
      this.downAt = 0;
      return "pc";
    }
    if (!this.downAt) {
      this.downAt = now;
      if (this.up) this.upUntil = now;
    }
    const hopeless = pcState === "none" || pcState === "unauthorized";
    if (!hopeless && now - this.downAt < PC_LINK_WAIT_MS) return "wait";
    this.up = false;
    return "phone";
  }
}

/**
 * "leave": the PC answers it (mode "pc_off" while the link to the PC is up); "stale": too
 * old to run now, say so; "unsure": sent while the PC was linked (`pcUpUntil`), so it may
 * have answered it, say so; "run": answer it here.
 */
export function whatsappDecision(
  mode: WhatsAppMode,
  pcState: string,
  sentAt: number,
  now: number,
  pcUpUntil = 0,
): "leave" | "stale" | "unsure" | "run" {
  if (mode === "pc_off" && pcState === "online") return "leave";
  if (now - sentAt > WA_STALE_MS) return "stale";
  if (mode === "pc_off" && sentAt <= pcUpUntil) return "unsure";
  return "run";
}
