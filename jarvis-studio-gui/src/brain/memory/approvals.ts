/**
 * The approval ledger (MASTERPLAN idea 10, "earned trust", first step): every yes or no
 * the user gives a consent prompt, and Memory ▸ What I’ve learned, the read-only "what you usually
 * approve" list built from it. Recording only: nothing here changes whether JARVIS asks.
 *
 * Recorded where the user actually answers: the in-app card (`useTaskCenter`), a Send /
 * Cancel notification answered away from the app (`decisions.ts`), and the PC action
 * dialog (`usePcLink`). An unanswered prompt, or one closed because its task ended, is not
 * an answer and isn't recorded. Who and where only, never a message's words.
 *
 * The decisions (cleaning, capping, grouping, labels) are Rust
 * (`core/src/memory/approvals.rs`); this module keeps the list, on this phone only.
 */

import { coreCall } from "../core";

export const APPROVALS_KEY = "jarvis.approvals.v1";

/** One answer (Rust `approvals::Entry`). */
export interface ApprovalEntry {
  /** "message", "call", "task" (a phone task's up-front consent) or "pc". */
  kind: string;
  contact: string;
  /** The app's id: "whatsapp", "sms", "phone", "pc". */
  app: string;
  yes: boolean;
  /** "app" (the card) or "notification". */
  via: string;
  at: number;
}

/** What the user usually answers for one kind, contact and app (Rust `approvals::Usual`). */
export interface UsualApproval {
  id: string;
  label: string;
  kind: string;
  contact: string;
  app: string;
  yes: number;
  no: number;
  /** Approvals since the last decline. */
  streak: number;
  last: number;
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

const isEntry = (e: unknown): e is ApprovalEntry => {
  const x = e as ApprovalEntry | null;
  return (
    !!x && typeof x.kind === "string" && typeof x.yes === "boolean" && typeof x.at === "number"
  );
};

function load(): ApprovalEntry[] {
  try {
    const parsed: unknown = JSON.parse(store().getItem(APPROVALS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
  } catch {
    return [];
  }
}

/** Record one answer. Never throws: a full or missing store loses the entry, nothing else. */
export function noteApproval(
  entry: Omit<ApprovalEntry, "at" | "contact" | "app" | "via"> &
    Partial<Pick<ApprovalEntry, "contact" | "app" | "via">>,
  now = Date.now(),
): void {
  try {
    const next = coreCall<ApprovalEntry[]>("memory.approval_record", load(), {
      contact: "",
      app: "",
      via: "app",
      ...entry,
      at: now,
    });
    store().setItem(APPROVALS_KEY, JSON.stringify(next));
  } catch {
    // The ledger is a record, never a gate: losing an entry must not stop the action.
  }
}

/** Every answer, oldest first. */
export function listApprovals(): ApprovalEntry[] {
  return load();
}

/** What the user usually approves, most approvals in a row first. */
export function usualApprovals(): UsualApproval[] {
  return coreCall<UsualApproval[]>("memory.approval_usual", load());
}

/** Forget every answer of one row (a `UsualApproval`'s id), from Memory ▸ What I’ve learned. */
export function forgetApproval(id: string): void {
  try {
    store().setItem(APPROVALS_KEY, JSON.stringify(coreCall<ApprovalEntry[]>("memory.approval_forget", load(), id)));
  } catch {
    // Storage unavailable: the row stays, and nothing else changes.
  }
}
