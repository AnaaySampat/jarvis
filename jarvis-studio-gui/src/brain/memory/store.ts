/**
 * On-device memory + conversation history.
 *
 * Port of `reference/python-backend-spec/memory_store.py`. The LOGIC ports directly;
 * only the STORAGE backend changes: the Python version writes JSON files in an
 * app-data dir, the Android version persists to the WebView's `localStorage` (the
 * phone's app-private storage — survives relaunch). If storage is unavailable
 * (blocked, or a non-DOM dev context) it transparently falls back to in-memory, so
 * the brain still runs.
 *
 * Two things live here (as in the Python brain):
 *   1. durable FACTS about the user (remember/forget),
 *   2. CONVERSATION history (recent turns, archived "Recents").
 * (Playbooks live in ./playbooks.ts — a separate small store, not part of this class.)
 *
 * Context tuning carried from project memory: store ~40 turns, keep replies clipped
 * to ~2800 chars so a long answer can't blow up the persisted history.
 */

import { asked } from "../attachments";
import { coreCall } from "../core";
import type { ChatMessage, ToolResult } from "../types";

export interface MemoryStore {
  // ── Durable facts ──
  remember(text: string, saJson?: string): Promise<ToolResult>;
  forget(text: string): Promise<ToolResult>;
  facts(query?: string, saJson?: string): Promise<string[]>;
  /** Every fact with when it was learned (ms; absent for facts older than the
   *  timestamps) — for the Memory view. */
  listFacts(): Promise<Array<{ text: string; ts?: number }>>;
  /** Forget exactly this fact — never a substring twin (the Memory view's Forget). */
  deleteFact(text: string): Promise<ToolResult>;

  // ── Conversation history ──
  /** The recent turns to send to the model (clipped). */
  recentTurns(limit?: number, excludeUiIds?: string[]): Promise<ChatMessage[]>;
  appendTurn(message: ChatMessage): Promise<void>;
  recentChatTurns?(): Promise<ChatMessage[]>;
  readChatTurns?(): ChatMessage[];
  saveChatTurn?(message: ChatMessage): Promise<boolean>;
  beginChatTurn?(user: ChatMessage, reply: ChatMessage): Promise<boolean>;
  updateChatTurn?(message: ChatMessage): Promise<boolean>;
  /** "New chat" archives; voice "clear" destroys (mirrors S39 behaviour). FALSE when
   *  the chat couldn't be saved: it stays the active one. */
  archiveConversation(): Promise<boolean>;
  clearConversation(): Promise<ToolResult>;
  /** Saved threads for the chat Recents drawer. */
  listRecents(): Promise<ArchivedThread[]>;
  loadRecent(id: string): Promise<ChatMessage[] | null>;
  deleteRecent(id: string): Promise<void>;
  clearRecents(): Promise<void>;
  /** Make a saved thread the active conversation, saving the one it replaces. FALSE when
   *  the thread is gone or the swap couldn't be saved: both stay where they were. */
  restoreRecent(id: string): Promise<boolean>;
}

const FACTS_KEY = "jarvis.android.facts.v1";
/** fact text → when it was learned. Separate from FACTS_KEY so the fact list keeps
 *  its plain string[] shape (recall, prompts and existing installs all read it). */
const FACT_TIMES_KEY = "jarvis.android.facts.at.v1";
/** fact key → when it was forgotten (ms). Tombstones, so a fact forgotten here doesn't
 *  come back from the PC (memory/sync.ts). */
const FACT_GONE_KEY = "jarvis.android.facts.gone.v1";
// Tombstones live 90 days and a turn is clipped at 2800 chars: both limits are in
// core/src/memory/keyword.rs (GONE_KEEP_MS, CLIP_CHARS).
const TURNS_KEY = "jarvis.android.turns.v1";
const RECENTS_KEY = "jarvis.android.recents.v1";

const MAX_TURNS = 40; // store ~40 turns (project context-tuning note)
const MAX_RECENTS = 30; // cap the archived "Recents" list

/** Minimal string KV — localStorage when available, else an in-process Map. */
export interface KV {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export function makeKV(): KV {
  try {
    if (typeof localStorage !== "undefined") {
      const probe = "__jarvis_probe__";
      localStorage.setItem(probe, "1");
      localStorage.removeItem(probe);
      return {
        get: (k) => localStorage.getItem(k),
        set: (k, v) => localStorage.setItem(k, v),
        remove: (k) => localStorage.removeItem(k),
      };
    }
  } catch {
    /* storage blocked (private mode / no DOM) — fall through to memory */
  }
  const mem = new Map<string, string>();
  return {
    get: (k) => (mem.has(k) ? (mem.get(k) as string) : null),
    set: (k, v) => {
      mem.set(k, v);
    },
    remove: (k) => {
      mem.delete(k);
    },
  };
}

export function readJson<T>(kv: KV, key: string, fallback: T): T {
  try {
    const raw = kv.get(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Persist `value`. Returns FALSE when the write failed (quota exceeded, storage
 *  blocked, unserialisable value) so callers that report success to the user can
 *  tell the truth. Callers that genuinely don't care may ignore the result. */
export function writeJson(kv: KV, key: string, value: unknown): boolean {
  try {
    kv.set(key, JSON.stringify(value));
    return true;
  } catch {
    /* quota / serialization failure — the caller decides whether it matters */
    return false;
  }
}

/** Dynamically import vectorStore.ts and run `fn`, swallowing any failure. */
async function withVectorStore<T>(
  fn: (mod: typeof import("./vectorStore")) => Promise<T> | T,
  onError?: (e: unknown) => void,
): Promise<T | undefined> {
  try {
    const mod = await import("./vectorStore");
    return await fn(mod);
  } catch (e) {
    onError?.(e);
    return undefined;
  }
}

/** Clip a turn's content (CLIP_CHARS) before persisting. Logic: core/src/memory/keyword.rs. */
function clip(text: string): string {
  return coreCall("memory.clip", text);
}

/**
 * Embeddings-free fact ranker for tiers without Vertex (no semantic search
 * available): the top `k` facts by shared keywords, or all of them when nothing
 * overlaps. One call over every fact. Logic: core/src/memory/keyword.rs.
 */
export function keywordRank(query: string, facts: string[], k = 3): string[] {
  return coreCall("memory.keyword_rank", query, facts, k);
}

/** `factKey` over many texts in one call. */
function factKeys(texts: string[]): string[] {
  return coreCall("memory.fact_keys", texts);
}

export interface ArchivedThread {
  id: string;
  title: string;
  savedAt: number;
  turns: ChatMessage[];
}

/** A fact's identity across devices: its text, lower-cased, spacing collapsed, no
 *  trailing full stop. Mirrors the desktop's memory_sync.fact_key. */
export function factKey(text: string): string {
  return coreCall("memory.fact_key", text);
}

const goneKv = makeKV();

/** Forgotten facts (key → ms), for memory/sync.ts. */
export function factTombstones(): Record<string, number> {
  return readJson<Record<string, number>>(goneKv, FACT_GONE_KEY, {});
}

/** Record (or with `at` 0, clear) a forgotten fact. Old tombstones age out
 *  (GONE_KEEP_MS) and only the newest 2000 are kept — the merge is in
 *  core/src/memory/keyword.rs, which takes and returns `[key, ms]` pairs so the
 *  stored order survives. */
export function markFactGone(keys: string[], at: number = Date.now()): void {
  const stored = Object.entries(factTombstones()).filter((entry): entry is [string, number] =>
    Number.isFinite(entry[1]),
  );
  const merged = coreCall<Array<[string, number]>>(
    "memory.merge_tombstones",
    stored,
    keys,
    at,
    Date.now(),
  );
  writeJson(goneKv, FACT_GONE_KEY, Object.fromEntries(merged));
}

/** Persistent store backed by localStorage (with an in-memory fallback). */
export class PersistentStore implements MemoryStore {
  private kv: KV;

  constructor(kv?: KV) {
    this.kv = kv ?? makeKV();
  }

  // ── Durable facts ──
  async remember(text: string, saJson?: string): Promise<ToolResult> {
    const t = text.trim();
    if (!t) return { ok: false, summary: "Nothing to remember." };
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    if (!facts.includes(t)) {
      facts.push(t);
      const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
      times[t] = Date.now();
      writeJson(this.kv, FACT_TIMES_KEY, times);
      // The write can genuinely fail (localStorage quota is shared with archived
      // threads and fills up). Reporting ok:true regardless meant JARVIS promised to
      // remember something that was gone on the next read.
      if (!writeJson(this.kv, FACTS_KEY, facts)) {
        return {
          ok: false,
          summary: "I couldn't save that, sir — my on-device storage is full.",
          error: "storage_full",
        };
      }
      markFactGone([factKey(t)], 0); // known again: no longer forgotten

      // Also index it for semantic search when there's a Vertex credential. Not waited
      // for: the fact is saved, and the embedding is a network round trip the reply
      // shouldn't sit behind.
      if (saJson) this.embedLater(t, saJson);
    }
    return { ok: true, summary: "Got it — I'll remember that." };
  }

  /** Embed a saved fact for semantic search, after the current work: one at a time (a PC
   *  sync can bring many), and only if it is still a fact by then, so a forget that lands
   *  while the request is out can't bring it back through semantic recall. */
  private embedLater(text: string, saJson: string): void {
    this.embedding = this.embedding.then(() =>
      withVectorStore(
        async (m) => {
          const vector = await m.generateEmbedding(text, saJson);
          if (readJson<string[]>(this.kv, FACTS_KEY, []).includes(text))
            m.addVectorRecord(String(Date.now()), text, vector);
        },
        (e) => console.error("Vector embedding failed, but fact was saved:", e),
      ),
    );
  }
  /** Background embeddings, in order (withVectorStore never rejects). */
  private embedding: Promise<unknown> = Promise.resolve();

  async forget(text: string): Promise<ToolResult> {
    const t = text.trim().toLowerCase();
    if (t === "everything") {
      markFactGone(factKeys(readJson<string[]>(this.kv, FACTS_KEY, [])));
      writeJson(this.kv, FACTS_KEY, []);
      await withVectorStore((m) => m.clearVectors());
      return { ok: true, summary: "Forgotten everything I knew about you." };
    }
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    const { kept, removed } = coreCall<{ kept: string[]; removed: string[] }>(
      "memory.split_forgotten",
      facts,
      text,
    );
    writeJson(this.kv, FACTS_KEY, kept);
    markFactGone(factKeys(removed));

    await withVectorStore((m) => {
      for (const factText of removed) m.deleteVectorRecordByText(factText);
    });

    // A no-op deletion is not a success: the model is told tool results are the
    // source of truth, so ok:true here had it report the fact as deleted.
    return kept.length === facts.length
      ? { ok: false, summary: "I don't have anything matching that, sir.", error: "no_match" }
      : { ok: true, summary: "Forgotten." };
  }

  async listFacts(): Promise<Array<{ text: string; ts?: number }>> {
    const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
    return readJson<string[]>(this.kv, FACTS_KEY, []).map((text) => ({ text, ts: times[text] }));
  }

  async deleteFact(text: string): Promise<ToolResult> {
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    if (!facts.includes(text))
      return { ok: false, summary: "That fact is already gone.", error: "no_match" };
    writeJson(
      this.kv,
      FACTS_KEY,
      facts.filter((f) => f !== text),
    );
    const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
    delete times[text];
    writeJson(this.kv, FACT_TIMES_KEY, times);
    markFactGone([factKey(text)]);
    await withVectorStore((m) => m.deleteVectorRecordByText(text));
    return { ok: true, summary: "Forgotten." };
  }

  async facts(query?: string, saJson?: string): Promise<string[]> {
    const allFacts = readJson<string[]>(this.kv, FACTS_KEY, []);
    if (!query || allFacts.length < 5) {
      // Fast path: if no query or very few facts, just return all of them
      return allFacts;
    }
    if (!saJson) return keywordRank(query, allFacts);

    const top = await withVectorStore(
      // Nothing embedded yet (facts from before the credential, or synced from the PC):
      // the embedding round trip could only come back empty and fall back to keywords.
      async (m) =>
        m.loadVectors().length ? m.searchTopK(await m.generateEmbedding(query, saJson), 3) : [],
      (e) => console.error("Semantic search failed, falling back to keyword rank:", e),
    );
    if (top && top.length > 0) return top.map((r) => r.text);

    return keywordRank(query, allFacts);
  }

  // ── Conversation history ──
  async recentTurns(limit = MAX_TURNS, excludeUiIds: string[] = []): Promise<ChatMessage[]> {
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    return turns
      .filter(
        (turn) => !turn.external && !turn.uiPending && !excludeUiIds.includes(turn.uiId ?? ""),
      )
      .slice(-limit)
      .map(({ uiId: _id, uiPending: _pending, ...turn }) => turn);
  }

  readChatTurns(): ChatMessage[] {
    return readJson<ChatMessage[]>(this.kv, TURNS_KEY, []).slice(-MAX_TURNS);
  }
  async recentChatTurns(): Promise<ChatMessage[]> {
    return this.readChatTurns();
  }

  async saveChatTurn(message: ChatMessage): Promise<boolean> {
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    const clean = {
      role: message.role,
      content: clip(message.content),
      ...(message.display ? { display: message.display } : {}),
      ...(message.external ? { external: true } : {}),
      ...(message.routine ? { routine: message.routine } : {}),
      uiId: message.uiId,
      uiPending: message.uiPending === true,
    };
    const index = turns.findIndex((t) => t.uiId && t.uiId === message.uiId);
    if (index >= 0) turns[index] = clean;
    else turns.push(clean);
    return writeJson(this.kv, TURNS_KEY, turns.slice(-MAX_TURNS));
  }
  async beginChatTurn(user: ChatMessage, reply: ChatMessage): Promise<boolean> {
    const clean = (message: ChatMessage): ChatMessage => ({
      role: message.role,
      content: clip(message.content),
      ...(message.display ? { display: message.display } : {}),
      ...(message.external ? { external: true } : {}),
      ...(message.routine ? { routine: message.routine } : {}),
      uiId: message.uiId,
      uiPending: message.uiPending === true,
    });
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    return writeJson(this.kv, TURNS_KEY, [...turns, clean(user), clean(reply)].slice(-MAX_TURNS));
  }

  /** Patches active or archived turns; a deleted/switched chat is never recreated. */
  async updateChatTurn(message: ChatMessage): Promise<boolean> {
    if (!message.uiId) return false;
    const update = (turn: ChatMessage) => ({
      ...turn,
      content: clip(message.content),
      ...(message.display ? { display: message.display } : {}),
      ...(message.trace ? { trace: message.trace } : {}),
      uiPending: false,
    });
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    if (turns.some((t) => t.uiId === message.uiId))
      return writeJson(
        this.kv,
        TURNS_KEY,
        turns.map((t) => (t.uiId === message.uiId ? update(t) : t)),
      );
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    if (!recents.some((r) => r.turns.some((t) => t.uiId === message.uiId))) return false;
    return writeJson(
      this.kv,
      RECENTS_KEY,
      recents.map((r) => ({
        ...r,
        turns: r.turns.map((t) => (t.uiId === message.uiId ? update(t) : t)),
      })),
    );
  }

  async appendTurn(message: ChatMessage): Promise<void> {
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    turns.push({ ...message, content: clip(message.content) });
    // Keep only the last MAX_TURNS so persisted history stays bounded.
    writeJson(this.kv, TURNS_KEY, turns.slice(-MAX_TURNS));
  }

  async archiveConversation(): Promise<boolean> {
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    if (!turns.length) return true;
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    const saved = [...recents, asThread(turns)].slice(-MAX_RECENTS);
    // Clear the chat only once its copy is stored: a full storage used to lose it.
    if (!writeJson(this.kv, RECENTS_KEY, saved)) return false;
    return writeJson(this.kv, TURNS_KEY, []);
  }

  async clearConversation(): Promise<ToolResult> {
    writeJson(this.kv, TURNS_KEY, []);
    return { ok: true, summary: "Conversation cleared." };
  }

  async listRecents(): Promise<ArchivedThread[]> {
    return readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []).slice().reverse();
  }

  async loadRecent(id: string): Promise<ChatMessage[] | null> {
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    const hit = recents.find((r) => r.id === id);
    return hit ? [...hit.turns] : null;
  }

  async deleteRecent(id: string): Promise<void> {
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    writeJson(
      this.kv,
      RECENTS_KEY,
      recents.filter((r) => r.id !== id),
    );
  }

  async clearRecents(): Promise<void> {
    writeJson(this.kv, RECENTS_KEY, []);
  }

  async restoreRecent(id: string): Promise<boolean> {
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    const opened = recents.find((r) => r.id === id);
    if (!opened) return false;
    const current = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    // The opened thread leaves the list while it's the active one (the desktop's
    // pop_conversation), or New chat would save it a second time.
    const rest = recents.filter((r) => r.id !== id);
    if (current.length) rest.push(asThread(current));
    if (!writeJson(this.kv, RECENTS_KEY, rest)) return false;
    if (writeJson(this.kv, TURNS_KEY, opened.turns)) return true;
    writeJson(this.kv, RECENTS_KEY, recents);
    return false;
  }
}

/** The active conversation as an entry of the Recents list. */
function asThread(turns: ChatMessage[]): ArchivedThread {
  const firstUser = turns.find((t) => t.role === "user");
  const title = (
    firstUser?.display ?? (firstUser ? asked(firstUser.content).words : "Conversation")
  ).slice(0, 60);
  return { id: `t_${Date.now().toString(36)}`, title, savedAt: Date.now(), turns };
}

/** The default store the brain uses: persistent when storage is available. */
export function createStore(): MemoryStore {
  return new PersistentStore();
}
