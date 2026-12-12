/**
 * Blip, JARVIS's companion: the small drone that sits on the home screen's bar.
 *
 * Every decision about it — its look, its mood, what it does next and how it answers a
 * touch — is the Rust core's `pet` domain (core/src/pet.rs). This module keeps the two
 * things that are state: the per-install seed its look is drawn from, and the on/off
 * switch in Appearance ▸ Blip. Both stay on the device; nothing about Blip is ever sent.
 */

import { coreCall } from "../brain/core";

export type Personality = "curious" | "sleepy" | "zippy" | "cheerful";
export type Mood =
  | "booting"
  | "listening"
  | "thinking"
  | "working"
  | "speaking"
  | "worried"
  | "concerned"
  | "unsure"
  | "proud"
  | "content"
  | "sleepy"
  | "idle";
export type Act =
  | "blink"
  | "look"
  | "scan"
  | "tilt"
  | "spin"
  | "hop"
  | "wave"
  | "beep"
  | "yawn"
  | "doze"
  | "stretch"
  | "startle"
  | "wake"
  | "pet"
  | "dizzy"
  | "nod";
export type Outcome = "succeeded" | "failed" | "unsure" | "none";

export interface PetIdentity {
  name: string;
  shell: string;
  antenna: string;
  accessory: string;
  personality: Personality;
  shiny: boolean;
  scale: number;
}

export interface MoodFacts {
  status?: string;
  booting?: boolean;
  online?: boolean;
  outcome?: Outcome | null;
  outcomeAgeMs?: number;
  idleMs?: number;
  hour?: number;
}

export interface ActStep {
  act: Act | null;
  delayMs: number;
  durationMs: number;
  rng: number;
}

const KEY = "jarvis.pet.v1";

interface Stored {
  seed: number;
  enabled: boolean;
}

function freshSeed(): number {
  try {
    return crypto.getRandomValues(new Uint32Array(1))[0];
  } catch {
    return Math.floor(Math.random() * 2 ** 32) >>> 0;
  }
}

function load(): Stored {
  let stored: Partial<Stored> = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) || "{}") ?? {};
  } catch {
    /* unreadable: start over */
  }
  const seed = Number.isInteger(stored.seed) ? (stored.seed as number) >>> 0 : null;
  const next: Stored = { seed: seed ?? freshSeed(), enabled: stored.enabled !== false };
  if (seed === null) save(next);
  return next;
}

function save(s: Stored): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage full or unavailable: Blip just isn't remembered */
  }
}

const listeners = new Set<() => void>();

/** This install's seed, drawn once and kept. */
export const petSeed = (): number => load().seed;

/** Whether Blip shows (Appearance ▸ Blip). On unless switched off. */
export const petEnabled = (): boolean => load().enabled;

export function setPetEnabled(enabled: boolean): void {
  save({ ...load(), enabled });
  listeners.forEach((fn) => fn());
}

/** For useSyncExternalStore: told when the switch changes. */
export function subscribePet(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The Blip this seed draws, dressed for `date`. */
export function petIdentity(seed: number, date: Date = new Date()): PetIdentity {
  return coreCall("pet.identity", seed >>> 0, date.getMonth() + 1, date.getDate());
}

/** How a finished reply went, from its own tool results and cards only. */
export function replyOutcome(reply: {
  toolActivity?: { state?: unknown }[];
  actions?: unknown[];
}): Outcome {
  const states = (reply.toolActivity ?? []).map((row) => String(row?.state ?? ""));
  const oks = (reply.actions ?? []).map((card) => {
    const ok = (card as { ok?: unknown } | null)?.ok;
    return typeof ok === "boolean" ? ok : null;
  });
  return coreCall("pet.reply_outcome", states, oks);
}

export function petMood(facts: MoodFacts): Mood {
  const finite = (n: number | undefined) => (Number.isFinite(n) ? n : 0);
  return coreCall("pet.mood", {
    ...facts,
    outcomeAgeMs: finite(facts.outcomeAgeMs),
    idleMs: finite(facts.idleMs),
  });
}

/** The next idle act, drawn from `rng` (the returned `rng` draws the one after). */
export function nextAct(personality: Personality, mood: Mood, rng: number): ActStep {
  return coreCall("pet.next_act", personality, mood, rng >>> 0);
}

/** The act a tap or a long press gets. `taps`: taps in the last few seconds. */
export function petReact(
  gesture: "tap" | "hold",
  personality: Personality,
  mood: Mood,
  taps: number,
): { act: Act; durationMs: number } {
  return coreCall("pet.react", gesture, personality, mood, Math.max(0, Math.floor(taps)));
}

/** What Blip's status light and privacy indicator are decided from: facts the app
 *  already shows elsewhere (the home banner's readiness rows, the HUD status). */
export interface SignalFacts {
  status?: string;
  online?: boolean;
  /** The wake word is on: the microphone listens for "Hey Jarvis". */
  wakeWord?: boolean;
  /** The gesture camera is running. */
  camera?: boolean;
  /** App control; null while it's being checked. */
  appControl?: boolean | null;
  /** The PC link: idle, connecting, online, offline or unauthorized. */
  pc?: string;
  /** Set only when every model route is resting: ms until the first is back. */
  modelsRestMs?: number | null;
  /** A phone task is running, reading another app's screen. */
  phoneTask?: boolean;
}

export type SignalAction = "app_control" | "pc" | "models" | "voice" | "gestures";

export interface SignalLine {
  tone: "warn" | "privacy" | "ok";
  text: string;
  action: SignalAction | null;
  go: string | null;
}

export interface Signals {
  badge: "fix" | "resting" | null;
  mic: "off" | "wake" | "live";
  camera: boolean;
  pcLinked: boolean;
  lines: SignalLine[];
}

/** Blip's badge, antenna and lights, and the words a tap shows (core `pet.signals`). */
export function petSignals(facts: SignalFacts): Signals {
  const rest = facts.modelsRestMs;
  return coreCall("pet.signals", {
    status: facts.status ?? "",
    online: facts.online ?? null,
    wakeWord: Boolean(facts.wakeWord),
    camera: Boolean(facts.camera),
    appControl: typeof facts.appControl === "boolean" ? facts.appControl : null,
    pc: facts.pc ?? "idle",
    modelsRestMs: typeof rest === "number" && Number.isFinite(rest) ? Math.max(0, rest) : null,
    phoneTask: Boolean(facts.phoneTask),
  });
}
