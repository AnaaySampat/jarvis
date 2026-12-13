/**
 * Typed intent, logged beside the word lists (MASTERPLAN idea 9 / F5, first step).
 *
 * Every request the user makes at the phone is steered by English word lists: its class
 * (`taskModelClass`, which caps the model's thinking) and its tool groups (the
 * `TOOL_GROUPS` cues, which decide what is advertised). The `reply` tool now also carries
 * the model's own read of the class, and the groups the model actually needed are the ones
 * it called or loaded. This log keeps both, side by side, for two weeks, so real requests
 * show where the word lists fall off (Hinglish, Gujarati, slang) before anything is
 * changed to act on the model's read. It changes nothing a turn does.
 *
 * The comparison and the summary are the core's (`core/src/policy/intent.rs`). Stored on
 * the phone only (localStorage); the request's first 80 characters are kept so a
 * disagreement can be read, and leave the phone only through Diagnostics' Share button.
 */

import { coreCall } from "./core";
import type { ChatModelClass } from "./modelPolicy";

export const INTENT_LOG_KEY = "jarvis_intent_log_v1";
/** Two weeks: the plan asks for a week of real requests, with room to spare. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 600;
const WORDS = 80;

export interface IntentDiff {
  model_class: ChatModelClass | null;
  class_differs: boolean | null;
  missed: string[];
  unused: string[];
}

export interface IntentEntry {
  at: number;
  /** The request's first 80 characters. */
  words: string;
  regex: { class: ChatModelClass; cued: string[]; recent: string[] };
  model: { class?: string; used: string[] };
  diff: IntentDiff;
}

export interface IntentSummary {
  turns: number;
  labelled: number;
  class_differs: number;
  words_lighter: number;
  words_heavier: number;
  missed_turns: number;
  unused_turns: number;
  missed_by_group: Record<string, number>;
  unused_by_group: Record<string, number>;
}

export interface IntentRecord {
  words: string;
  regexClass: ChatModelClass;
  cued: string[];
  recent: string[];
  modelClass?: string;
  used: string[];
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const inMemory = new Map<string, string>();
const memoryStore: Store = {
  getItem: (k) => inMemory.get(k) ?? null,
  setItem: (k, v) => void inMemory.set(k, v),
  removeItem: (k) => void inMemory.delete(k),
};

function store(): Store {
  return typeof localStorage !== "undefined" ? localStorage : memoryStore;
}

const isEntry = (e: unknown): e is IntentEntry => {
  const x = e as IntentEntry | null;
  return (
    !!x &&
    typeof x.at === "number" &&
    typeof x.words === "string" &&
    typeof x.regex?.class === "string" &&
    Array.isArray(x.model?.used) &&
    Array.isArray(x.diff?.missed) &&
    Array.isArray(x.diff?.unused)
  );
};

/** The entries kept, oldest first, none older than two weeks. */
export function intentEntries(now = Date.now(), s: Store = store()): IntentEntry[] {
  try {
    const parsed: unknown = JSON.parse(s.getItem(INTENT_LOG_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isEntry).filter((e) => now - e.at < KEEP_MS) : [];
  } catch {
    return [];
  }
}

/** Log one turn. Never throws: a full or missing store must not fail the request. */
export function recordIntent(record: IntentRecord, now = Date.now(), s: Store = store()): void {
  try {
    const diff: IntentDiff = coreCall("policy.intent_diff", {
      regex_class: record.regexClass,
      cued: record.cued,
      recent: record.recent,
      model_class: record.modelClass ?? null,
      used: record.used,
    });
    const entry: IntentEntry = {
      at: now,
      words: record.words.replace(/\s+/g, " ").trim().slice(0, WORDS),
      regex: { class: record.regexClass, cued: record.cued, recent: record.recent },
      model: { ...(record.modelClass ? { class: record.modelClass } : {}), used: record.used },
      diff,
    };
    const kept = [...intentEntries(now, s), entry].slice(-MAX_ENTRIES);
    s.setItem(INTENT_LOG_KEY, JSON.stringify(kept));
  } catch {
    /* Logging is never worth a failed request. */
  }
}

export function intentSummary(entries: IntentEntry[] = intentEntries()): IntentSummary {
  return coreCall(
    "policy.intent_summary",
    entries.map((e) => ({ regex_class: e.regex.class, diff: e.diff })),
  );
}

export function clearIntentLog(s: Store = store()): void {
  try {
    s.removeItem(INTENT_LOG_KEY);
  } catch {
    /* nothing to clear */
  }
}
