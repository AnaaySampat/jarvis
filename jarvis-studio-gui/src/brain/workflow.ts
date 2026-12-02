/** Conversation-level checkpoints supplement the native phone-task journal.
 * No provider payloads or credentials are persisted. Recovery never automatically replays effects.
 */
import { makeKV, type KV } from "./memory/store";
import { resultId, type AgentResult } from "./results";
import { newMetrics, type ToolMetrics } from "./toolMetrics";

export interface Workflow {
  version: 1;
  id: string;
  objective: string;
  state: "running" | "succeeded" | "suspended";
  updated: number;
  plan: string[];
  results: AgentResult[];
  pending: { id: string; tool: string; state: "intent_recorded"; effect?: boolean } | null;
  /** Original authority, retained across continuation. Missing on legacy records. */
  scope?: { onlyTools: string[] | null; informationOnly: boolean };
  /** Write-ahead effect identities. Hashes only; no raw tool arguments. */
  operations?: Array<{ id: string; key: string; tool: string; resultId?: string; nativeOutcomeId?: string }>;
  outcome?: import("./results").ResultStatus | "cancelled";
  cancelRequested?: boolean;
  reason?: string;
  completion?: import("./completion").CompletionVerdict;
  metrics?: ToolMetrics;
}
const KEY = "jarvis.android.workflows.v1";
const liveWorkflows = new Set<string>();
const stopRequests = new Set<string>();
const listeners = new Set<() => void>();
const SUCCEEDED_KEEP_MS = 30 * 86400000;

/** One stored record as pruning reads it, with its JSON exactly as it sits in storage. */
interface Entry {
  id: string;
  state: Workflow["state"];
  updated: number;
  json: string;
}
/**
 * What storage held when this process last read or wrote the journal. Every request saves
 * its run several times and the journal keeps a month of runs (megabytes once web pages
 * and searches are in their findings), so re-parsing, re-checking and re-serialising all
 * of it on every save cost more than anything else the brain does around a model call.
 * `raw` is a stored string that already passed the record checks; `entries` are its
 * records' JSON. Used only while storage still holds exactly `raw`, so a write from
 * anywhere else just means one full read.
 */
interface JournalCache {
  raw: string | null;
  entries: Entry[] | null;
}
/** The default storage is one localStorage key, so its journals share one cache. */
const sharedCache: JournalCache = { raw: null, entries: null };

/** A stored record that fails the journal's shape checks. Typed as what it should be;
 *  every field is checked, because it came from storage. */
function invalidRecord(r: Workflow | null): boolean {
  return (
    !r ||
    r.version !== 1 ||
    typeof r.id !== "string" ||
    typeof r.objective !== "string" ||
    !Number.isFinite(r.updated) ||
    !Array.isArray(r.plan) || r.plan.some((step: unknown) => typeof step !== "string") ||
    !["running", "succeeded", "suspended"].includes(r.state) ||
    !Array.isArray(r.results) ||
    (r.scope !== undefined && (!r.scope || typeof r.scope.informationOnly !== "boolean" ||
      (r.scope.onlyTools !== null && (!Array.isArray(r.scope.onlyTools) ||
        r.scope.onlyTools.some((name: unknown) => typeof name !== "string"))))) ||
    r.results.some((result: AgentResult) => !result || typeof result.summary !== "string" || typeof result.ok !== "boolean") ||
    (r.operations !== undefined && (!Array.isArray(r.operations) || r.operations.some(
      (op: NonNullable<Workflow["operations"]>[number]) => !op || typeof op.id !== "string" ||
        !/^[a-f0-9]{64}$/.test(op.key) || typeof op.tool !== "string" ||
        (op.resultId !== undefined && typeof op.resultId !== "string") ||
        (op.nativeOutcomeId !== undefined && typeof op.nativeOutcomeId !== "string"),
    ))) ||
    (r.pending !== null && (!r.pending || typeof r.pending.id !== "string" || typeof r.pending.tool !== "string" || r.pending.state !== "intent_recorded" ||
      (r.pending.effect !== undefined && typeof r.pending.effect !== "boolean")))
  );
}

const CHECKPOINT_FAILED = "Workflow checkpoint could not be saved; no further action was run.";

/** In-process notifications only: checkpoint contents never travel in DOM events. */
export function subscribeWorkflows(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export class WorkflowJournal {
  private kv: KV;
  private cache: JournalCache;
  constructor(
    kv?: KV,
    private live: Set<string> = kv ? new Set() : liveWorkflows,
  ) {
    this.cache = kv ? { raw: null, entries: null } : sharedCache;
    this.kv = kv ?? {
      get: (key) => this.storage().get(key),
      set: (key, value) => this.storage().set(key, value),
      remove: (key) => this.storage().remove(key),
    };
  }
  private fallback = makeKV(); // non-DOM test/development only
  private storage(): KV {
    if (typeof localStorage !== "undefined") {
      // Unlike memory storage, never silently fall back when persistence is full.
      return {
        get: (k) => localStorage.getItem(k),
        set: (k, v) => localStorage.setItem(k, v),
        remove: (k) => localStorage.removeItem(k),
      };
    }
    if ("__TAURI_INTERNALS__" in globalThis)
      throw new Error("Durable workflow storage is unavailable.");
    return this.fallback;
  }
  /** The stored string and its records, checked unless this process already checked or
   *  wrote exactly that string. Always freshly parsed: callers may change what they get. */
  private read(): { raw: string | null; records: Workflow[] } {
    const raw = this.kv.get(KEY);
    if (!raw) return { raw: null, records: [] };
    const records: unknown = JSON.parse(raw);
    if (raw !== this.cache.raw) {
      if (!Array.isArray(records) || (records as Array<Workflow | null>).some(invalidRecord))
        throw new Error("Workflow journal is invalid. Inspect stored work before continuing.");
      this.cache.raw = raw;
      this.cache.entries = null;
    }
    return { raw, records: records as Workflow[] };
  }
  private all(): Workflow[] {
    return this.read().records;
  }
  /** The stored records as pruning reads them, reusing their stored JSON when it is known. */
  private entries(): Entry[] {
    const stored = this.kv.get(KEY);
    if (stored && stored === this.cache.raw && this.cache.entries) return this.cache.entries;
    const { raw, records } = this.read();
    const entries = records.map((r) => ({
      id: r.id,
      state: r.state,
      updated: r.updated,
      json: JSON.stringify(r),
    }));
    if (raw && raw === this.cache.raw) this.cache.entries = entries;
    return entries;
  }
  save(run: Workflow): void {
    if (stopRequests.has(run.id)) run.cancelRequested = true;
    if (run.state !== "running") this.live.delete(run.id);
    run.updated = Date.now();
    const metrics = (run.metrics ??= {
      started_at_ms: run.updated,
      elapsed_ms: 0,
      model_decisions: 0,
      tool_calls: 0,
      unverified_results: 0,
      provider_cost: null,
    });
    if (run.state !== "running") metrics.ended_at_ms ??= run.updated;
    metrics.elapsed_ms = Math.max(0, (metrics.ended_at_ms ?? run.updated) - metrics.started_at_ms);
    metrics.tool_calls = run.plan.length;
    metrics.unverified_results = run.results.filter((r) => r.status === "unverified").length;
    const before = this.entries();
    // Only the run being saved is serialised; every other record keeps its stored JSON, so
    // the string written is exactly what JSON.stringify of all the records would give.
    let json: string;
    try {
      json = JSON.stringify(run);
    } catch {
      throw new Error(CHECKPOINT_FAILED);
    }
    const now = Date.now();
    // Preserve suspended work; prune old successful runs first.
    const kept = [
      ...before.filter((e) => e.id !== run.id),
      { id: run.id, state: run.state, updated: run.updated, json },
    ].filter((e) => e.state !== "succeeded" || e.updated > now - SUCCEEDED_KEEP_MS);
    const raw = `[${kept.map((e) => e.json).join(",")}]`;
    try {
      this.kv.set(KEY, raw);
    } catch {
      throw new Error(CHECKPOINT_FAILED);
    }
    // A run that fails the record checks is stored as before, and the next read refuses
    // the journal as before: only a checked journal is remembered as checked.
    const checked = !invalidRecord(JSON.parse(json));
    this.cache.raw = checked ? raw : null;
    this.cache.entries = checked ? kept : null;
    if (run.state === "running") this.live.add(run.id);
    else stopRequests.delete(run.id);
    for (const listener of listeners) {
      try { listener(); } catch { /* Observers cannot prevent checkpoint persistence. */ }
    }
  }
  list(): Workflow[] { return this.all(); }
  isLive(id: string): boolean { return this.live.has(id); }

  requestStop(id: string): boolean {
    const run = this.all().find((item) => item.id === id);
    if (!run || run.state !== "running" || !this.live.has(id)) return false;
    stopRequests.add(id);
    run.cancelRequested = true;
    this.save(run);
    return true;
  }

  shouldStop(id: string): boolean { return stopRequests.has(id); }

  /** Hide finished cards without deleting the journal or any unresolved work. */
  // The UI owns dismissal; this journal deliberately has no destructive clear action.
  /** A new running workflow, saved. `scope` is its tool authority, recorded in the same
   *  save rather than a second one straight after. */
  begin(objective: string, scope?: Workflow["scope"]): Workflow {
    const run: Workflow = {
      version: 1,
      id: resultId(),
      objective,
      state: "running",
      updated: Date.now(),
      plan: [],
      results: [],
      pending: null,
      metrics: newMetrics(),
    };
    if (scope) run.scope = scope;
    this.save(run);
    return run;
  }
  recover(): Workflow[] {
    const interrupted = this.all().filter((r) => r.state === "running" && !this.live.has(r.id));
    for (const run of interrupted) {
      run.state = "suspended";
      run.reason =
        "Interrupted execution. Inspect and reconcile pending work before a new attempt; never replay it.";
      this.save(run);
    }
    return interrupted;
  }
  readResult(workflowId: string, id: string): AgentResult | undefined {
    return this.all()
      .find((r) => r.id === workflowId)
      ?.results.find((r) => r.result_id === id);
  }
  listSuspended(): Workflow[] {
    return this.all().filter((r) => r.state === "suspended");
  }
}
