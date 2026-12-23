/**
 * Phrasings JARVIS learned to run without a model (ARCHITECTURE §3 "Direct paths"). A
 * request the direct matcher didn't know goes to the model; when the model answers it with
 * one direct command (a switch, a timer, an alarm, a volume level, opening an app…) that
 * ran, its words are noted with that command. Once the model has answered the same words
 * the same way twice, or the user tapped Remember on the chip the first answer carried
 * (`confirmPhrasing`), they run directly, in a chain too. It only ever repeats what the
 * model already chose.
 *
 * What may be learned, a request's phrasing and matching it are Rust
 * (`core/src/language/direct_commands/learned.rs`); this module keeps the list, on this
 * phone only. Memory ▸ What I’ve learned lists them, and forgets one.
 */

import { coreCall } from "./core";
import { canonical } from "./tools/operations";
import type { ToolResult } from "./types";

export const LEARNED_PHRASINGS_KEY = "jarvis.learned-phrasings.v1";
/** How many times the model must answer a phrasing the same way before it runs directly. */
export const CONFIRMATIONS = 2;
/** The most phrasings kept; the one learned or confirmed longest ago goes first. */
const MAX_PHRASINGS = 200;
/** Commands that read their value from each request ("… 5 min timer" → "… 10 min timer"). */
const VALUED = new Set(["set_timer", "set_alarm", "set_volume"]);

/** A phrasing and the command it runs (Rust `direct_commands::Learned`). */
export interface Phrasing {
  phrase: string;
  name: string;
  args: Record<string, unknown>;
}

/** As kept: the request as last said, how often the model answered it so, and when. */
export interface StoredPhrasing extends Phrasing {
  said: string;
  seen: number;
  at: number;
}

type Store = Pick<Storage, "getItem" | "setItem">;

// Tests and the browser preview without storage keep the list in memory.
const inMemory = new Map<string, string>();
const memoryStore: Store = {
  getItem: (k) => inMemory.get(k) ?? null,
  setItem: (k, v) => void inMemory.set(k, v),
};

function store(): Store {
  return typeof localStorage !== "undefined" ? localStorage : memoryStore;
}

const isStored = (p: unknown): p is StoredPhrasing => {
  const x = p as StoredPhrasing | null;
  return (
    !!x &&
    typeof x.phrase === "string" &&
    typeof x.name === "string" &&
    typeof x.args === "object" &&
    x.args !== null &&
    typeof x.seen === "number" &&
    typeof x.at === "number"
  );
};

/** Every phrasing kept, confirmed or not. */
export function listPhrasings(s: Store = store()): StoredPhrasing[] {
  try {
    const parsed: unknown = JSON.parse(s.getItem(LEARNED_PHRASINGS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isStored) : [];
  } catch {
    return [];
  }
}

function save(list: StoredPhrasing[], s: Store): void {
  const kept = [...list].sort((a, b) => b.at - a.at).slice(0, MAX_PHRASINGS);
  try {
    s.setItem(LEARNED_PHRASINGS_KEY, JSON.stringify(kept));
  } catch {
    // Storage full or unavailable: the phrasing is simply not learned.
  }
}

/** The phrasings that run directly: answered the same way `CONFIRMATIONS` times. */
export function confirmedPhrasings(s: Store = store()): Phrasing[] {
  return listPhrasings(s)
    .filter((p) => p.seen >= CONFIRMATIONS)
    .map(({ phrase, name, args }) => ({ phrase, name, args }));
}

const sameCommand = (a: Phrasing, b: Phrasing) =>
  a.name === b.name &&
  (VALUED.has(a.name) || JSON.stringify(canonical(a.args)) === JSON.stringify(canonical(b.args)));

/**
 * Note a request the model answered: `text` the user's words, `results` the turn's,
 * `after` JARVIS's reply before the request. Only a turn that ran exactly one call, which
 * worked or was sent unconfirmed (a Clock intent), is looked at; the core decides whether
 * its words are a phrasing. The same phrasing answered the same way again counts it once
 * more; answered another way, it starts over with the new command.
 */
export function learnFrom(
  text: string,
  results: ToolResult[],
  after = "",
  now = Date.now(),
  s: Store = store(),
): StoredPhrasing | undefined {
  const called = results.filter((r) => r.call);
  if (called.length !== 1) return undefined;
  const [result] = called;
  const status = result!.result?.status;
  if (!(result!.ok || status === "unverified") || status === "failed" || status === "blocked")
    return undefined;
  const { name, args } = result!.call!;
  const learned = coreCall<Phrasing | null>("language.learnable", text, name, args ?? {}, after);
  if (!learned) return undefined;
  const list = listPhrasings(s);
  const earlier = list.find((p) => p.phrase === learned.phrase);
  const seen = earlier && sameCommand(earlier, learned) ? earlier.seen + 1 : 1;
  const entry: StoredPhrasing = { ...learned, said: text.trim(), seen, at: now };
  save([...list.filter((p) => p !== earlier), entry], s);
  return entry;
}

/**
 * Run a phrasing directly from now on, without the model answering it the same way again:
 * the user tapped Remember on its first answer (MASTERPLAN quick win 13). Only while it is
 * still kept with that command: false once forgotten, or answered another way since.
 */
export function confirmPhrasing(learned: Phrasing, s: Store = store()): boolean {
  const list = listPhrasings(s);
  const entry = list.find((p) => p.phrase === learned.phrase && sameCommand(p, learned));
  if (!entry) return false;
  if (entry.seen < CONFIRMATIONS)
    save(
      list.map((p) => (p === entry ? { ...p, seen: CONFIRMATIONS } : p)),
      s,
    );
  return true;
}

/** Forget one phrasing (Memory ▸ What I’ve learned): the model answers it again. */
export function forgetPhrasing(phrase: string, s: Store = store()): void {
  save(
    listPhrasings(s).filter((p) => p.phrase !== phrase),
    s,
  );
}

/** Forget every phrasing. */
export function forgetAllPhrasings(s: Store = store()): void {
  save([], s);
}
