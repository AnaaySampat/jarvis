/**
 * Which contact the user meant by a name that matches several ("message Priya" with a
 * Priya Shah and a Priya Mehta saved). Native matching asks rather than guesses; once the
 * user has answered and the message or call went through, the answer is remembered for
 * that name, and next time it's offered first ("as before"). The approval card still names
 * the person and number before anything is sent, and declining it forgets the choice.
 *
 * The decisions (the name's key, whether an answer counts, which choice applies) are Rust
 * (`core/src/memory/contacts.rs`); this module keeps the list, on this phone only, and the
 * question still waiting for its answer, in memory only.
 */

import { coreCall } from "../core";

export const CONTACT_CHOICES_KEY = "jarvis.contact-choices.v1";

/** A remembered answer (Rust `contacts::Choice`). */
export interface ContactChoice {
  key: string;
  name: string;
  at: number;
}

/** A "which one?" waiting for its answer (Rust `contacts::Asked`). */
interface Asked {
  query: string;
  names: string[];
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

const isChoice = (c: unknown): c is ContactChoice => {
  const x = c as ContactChoice | null;
  return !!x && typeof x.key === "string" && typeof x.name === "string" && typeof x.at === "number";
};

function load(): ContactChoice[] {
  try {
    const parsed: unknown = JSON.parse(store().getItem(CONTACT_CHOICES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isChoice) : [];
  } catch {
    return [];
  }
}

function save(list: ContactChoice[]): void {
  try {
    store().setItem(CONTACT_CHOICES_KEY, JSON.stringify(list));
  } catch {
    // Storage full or unavailable: the choice is simply asked again next time.
  }
}

let asked: Asked | null = null;

/** The contact chosen for `query` before, when it's among the `names` it matches now. */
export function rememberedContact(query: string, names: string[]): string | null {
  return coreCall<string | null>("memory.contact_remembered", load(), query, names);
}

/** "Which Priya?" for `query` among `names` (Rust `contacts::Question`). */
export interface ContactQuestion {
  title: string;
  spoken: string;
  pick: string;
  options: string[];
}

/** The question to ask for `query` among `names`, or null when there's nothing to choose. */
export function contactQuestion(query: string, names: string[]): ContactQuestion | null {
  return coreCall<ContactQuestion | null>("memory.contact_question", query, names);
}

/** Native asked "which one?" for `query` among `names`: the next send may answer it. */
export function noteContactQuestion(query: string, names: string[], now = Date.now()): void {
  asked = { query, names, at: now };
}

/** A message or call to `name` went through: if it answered the open question, remember
 *  the answer. */
export function noteContactSent(name: string, now = Date.now()): void {
  const learned = coreCall<ContactChoice[] | null>(
    "memory.contact_learn",
    load(),
    asked,
    name,
    now,
  );
  if (learned) {
    save(learned);
    asked = null;
  }
}

/** Forget the choice for `query` (the user declined it). */
export function forgetContactChoice(query: string): void {
  save(coreCall<ContactChoice[]>("memory.contact_forget", load(), query));
}

/** Every remembered choice, most recent first. */
export function listContactChoices(): ContactChoice[] {
  return load();
}
