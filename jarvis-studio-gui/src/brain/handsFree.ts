/**
 * Hands-free with earbuds (MASTERPLAN idea 7): what JARVIS does given where its voice
 * goes. The phone reports its audio route (`poll_audio_route`, `AudioRoute.kt`); the
 * Rust core (`core/src/voice.rs`) decides, from that and the user's switches, whether the
 * user may cut a reply off by talking over it, how long the mic stays open for a
 * follow-up, and the driving profile; and, tick by tick, whether a mic open during a
 * reply has heard the user start to talk.
 */

import { coreCall } from "./core";

/** One audio device as the phone reports it: its kind (`AudioRoute.kt`'s name for an
 *  `AudioDeviceInfo` type) and a short product name, empty for the phone itself. */
export interface RouteDevice {
  type: string;
  name: string;
}

/** What `poll_audio_route` answers. `seq` grows whenever any of the rest changes. */
export interface AudioRouteSnapshot {
  seq: number;
  output: RouteDevice;
  input: RouteDevice;
  /** Android Auto (or the phone's own car mode) is on. */
  carMode: boolean;
}

export type RouteKind = "phone" | "earbuds" | "wired" | "car" | "speaker" | "other" | "unknown";

export interface HandsFree {
  route: {
    kind: RouteKind;
    /** The output's product name, cleaned; empty for the phone itself. */
    name: string;
    /** What the route indicator shows ("Galaxy Buds2", "Phone speaker", "Car: MY VW"). */
    label: string;
  };
  /** The switch is on and the sound is private: earbuds, a headset or the car. */
  active: boolean;
  /** The user may cut a reply off by talking over it (earbuds or a wired headset). */
  bargeIn: boolean;
  /** A reply read to the end opens the mic for a follow-up. */
  followUp: boolean;
  /** How long that window waits for speech. */
  followUpMs: number;
  /** The car: replies short and speakable, nothing that needs a look or a tap. */
  driving: boolean;
}

export interface HandsFreeSettings {
  /** Settings ▸ Voice ▸ Hands-free with earbuds (off by default). */
  handsFree: boolean;
  conversationMode: boolean;
}

/** The behaviour for a route (null: none read, off the phone or with the switch off). */
export function handsFreePolicy(
  snapshot: AudioRouteSnapshot | null,
  settings: HandsFreeSettings,
): HandsFree {
  return coreCall<HandsFree>("voice.hands_free", snapshot, {
    handsFree: settings.handsFree === true,
    conversationMode: settings.conversationMode === true,
  });
}

/** The levels a barge-in check looks at: the newest 6 s of 100 ms ticks. Older ticks add
 *  nothing to the room's level and would make every tick's call bigger. */
export const BARGE_WINDOW = 60;

/** Has the user started talking over JARVIS? `levels`: the RMS of each 100 ms tick since
 *  the mic opened. Only the newest BARGE_WINDOW go across. */
export function bargeInOnset(levels: number[]): boolean {
  const recent = levels.slice(-BARGE_WINDOW).map((v) => (Number.isFinite(v) ? v : 0));
  return coreCall<boolean>("voice.barge_in", recent);
}

/** What JARVIS does when the core can't answer (it is restarting after a failure): no
 *  route, nothing hands-free, conversation mode's follow-up as before. */
export function handsFreeFallback(conversationMode: boolean): HandsFree {
  return {
    route: { kind: "unknown", name: "", label: "" },
    active: false,
    bargeIn: false,
    followUp: conversationMode,
    followUpMs: 5000,
    driving: false,
  };
}

// ── For the route indicator: the behaviour now, while the switch is on ──
let now: HandsFree | null = null;
const listeners = new Set<() => void>();

/** The behaviour decided for the route now; null while the switch is off. */
export function handsFreeNow(): HandsFree | null {
  return now;
}

export function setHandsFreeNow(next: HandsFree | null): void {
  if (next === now) return;
  now = next;
  for (const listener of listeners) listener();
}

export function onHandsFreeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
