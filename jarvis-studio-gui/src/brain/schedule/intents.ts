/**
 * Standing intents: reminders that wait for an event instead of a clock time. "Next time
 * I get home, remind me about the prescription"; "when Mum messages, tell me to ask about
 * Sunday"; "when I mention the car, remind me the service is due". After OpenClaw's: matched
 * by rule (never a model call), at most 3 times (once for "next time"), at most once a day,
 * for 90 days, and only cancelled when the user says so.
 *
 * The model does the language work once, when it calls the tool: the event is an enum, the
 * count an integer, the subject a list of keywords. Nothing here parses a sentence.
 *
 * The decisions (validation, matching, the lifecycle, the words) are Rust:
 * `core/src/schedule/intents.rs`. This module keeps the effects: storage, ids, the clock,
 * and the native watcher. Two kinds of event, two places they're seen:
 * - What the user says to JARVIS, and a routine running: `intentNote` matches the turn
 *   when its request is built (requests/turnContext.ts): the user's words, or the routine
 *   the request says it runs (`ChatRequestContext.routine`). A hit becomes a note in that
 *   request. The model says it; nothing is run for it.
 * - Getting home and a message from someone: the phone sees these with JARVIS closed, so
 *   the armed ones go to StandingIntents.kt (`intents_sync`), which posts the reminder
 *   itself and logs the fire; `syncIntentFires` counts those here.
 */

import { coreCall } from "../core";
import { makeKV, readJson, writeJson } from "../memory/store";
import { intentsSync, pollIntentFires, type IntentWatchState } from "../platform";
import { localISODate } from "./store";

export interface StandingIntent {
  id: string;
  text: string;
  on: IntentEvent;
  /** `mention`: the keywords, as given; any one said fires it. */
  terms?: string[];
  from?: string;
  routine?: string;
  created: number;
  expires: number;
  cooldownMs: number;
  maxFires: number;
  fires: number;
  lastFired?: number;
  state: "armed" | "done" | "cancelled" | "expired";
  ended?: number;
}

export type IntentEvent = "mention" | "home" | "message" | "routine";

/** What the tool passes, typed as it declares it (manage_standing_reminder). */
export interface IntentInput {
  remind?: string;
  when?: IntentEvent;
  /** when "message": the person. */
  from?: string;
  /** when "mention": separate keywords or short phrases. */
  about?: string[];
  /** when "routine": the routine's name. */
  routine?: string;
  /** How many times (1 for "next time"); omitted: 3. */
  times?: number;
}

export interface IntentResult {
  ok: boolean;
  summary: string;
  intent?: StandingIntent;
}

interface Outcome extends IntentResult {
  list?: StandingIntent[];
}

const KEY = "jarvis.android.intents.v1";
/** The last native fire counted (StandingIntents.kt's `seq`, kept across restarts). */
const SEQ_KEY = "jarvis.android.intents.seq.v1";
const kv = makeKV();

function load(now = Date.now()): StandingIntent[] {
  const raw = readJson<unknown>(kv, KEY, []);
  const list = coreCall<StandingIntent[]>("schedule.intent_clean", Array.isArray(raw) ? raw : []);
  return coreCall("schedule.intent_tidy", list, now);
}

function save(list: StandingIntent[]): Promise<IntentWatchState | null> {
  writeJson(kv, KEY, list);
  return syncNative(list);
}

/** Hand the armed home/message intents to the native watcher; its reply says whether
 *  each can fire here. */
function syncNative(list: StandingIntent[]): Promise<IntentWatchState | null> {
  return intentsSync(coreCall("schedule.intent_watch", list, Date.now()));
}

/** On launch: the native list may predate this store (an upgrade, a reinstall). */
export function syncStandingIntents(): void {
  void syncNative(load());
}

export function listIntents(now = Date.now()): StandingIntent[] {
  return load(now);
}

/** "When you get home", "when Mum messages you", in words. */
export function intentTrigger(i: StandingIntent): string {
  return coreCall("schedule.intent_trigger", i);
}

function id(now: number): string {
  return `si-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Save a new intent. The reply says plainly when it can't fire here yet (no home Wi-Fi
 *  known, notification access off). */
export async function addIntent(input: IntentInput, now = Date.now()): Promise<IntentResult> {
  const before = load(now);
  // Off-device there's no native watcher: the reply is null.
  const state = await syncNative(before);
  const facts = {
    native: state !== null,
    homeKnown: (state?.homes ?? 0) > 0,
    notificationAccess: state?.access === true,
  };
  const res = coreCall<Outcome>(
    "schedule.intent_add",
    before,
    {
      remind: input.remind ?? "",
      when: input.when ?? null,
      from: input.from ?? "",
      about: input.about ?? [],
      routine: input.routine ?? "",
      times: input.times ?? null,
    },
    facts,
    now,
    id(now),
  );
  if (res.ok && res.list) await save(res.list);
  return { ok: res.ok, summary: res.summary, intent: res.intent };
}

/** Cancel one by its words, or every one (`all`). Never inferred from conversation. */
export async function cancelIntent(
  query: string,
  all = false,
  now = Date.now(),
): Promise<IntentResult> {
  const res = coreCall<Outcome>("schedule.intent_cancel", load(now), query, all, now);
  if (res.ok && res.list) await save(res.list);
  return { ok: res.ok, summary: res.summary, intent: res.intent };
}

export function describeIntents(now = Date.now()): IntentResult {
  return { ok: true, summary: coreCall("schedule.intent_describe", load(now), now) };
}

/**
 * A chat turn against the armed `mention` and `routine` intents: the user's words, or,
 * for a turn that runs a routine, that routine's name (its text is the routine's saved
 * steps, not the user's words). Fired ones are counted now, and come back as the request
 * note that tells the model to remind the user; "" when nothing fired.
 */
export function intentNote(text: string, routine: string | null = null, now = Date.now()): string {
  const list = load(now);
  if (!list.some((i) => i.state === "armed" && (i.on === "mention" || i.on === "routine")))
    return "";
  const res = coreCall<{ fired: StandingIntent[]; list: StandingIntent[] }>(
    "schedule.intent_match_chat",
    list,
    text,
    routine,
    now,
  );
  if (!res.fired.length) return "";
  void save(res.list);
  return coreCall(
    "schedule.intent_note",
    res.fired.map((i) => ({ text: i.text, set: localISODate(new Date(i.created)) })),
  );
}

/** Count the reminders the phone posted while JARVIS was closed. */
export async function syncIntentFires(): Promise<number> {
  const since = readJson<number>(kv, SEQ_KEY, 0);
  const res = await pollIntentFires(since);
  if (!res) return 0;
  // The native log restarted (app data cleared): start counting from it again.
  if (res.seq < since) {
    writeJson(kv, SEQ_KEY, res.seq);
    return 0;
  }
  if (res.fires.length) {
    await save(coreCall("schedule.intent_record_fires", load(), res.fires));
  }
  writeJson(kv, SEQ_KEY, res.seq);
  return res.fires.length;
}
