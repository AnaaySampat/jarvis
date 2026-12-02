import { describe, expect, it } from "vitest";
import type { KV } from "./memory/store";
import { WorkflowJournal, subscribeWorkflows } from "./workflow";
import { agentResult } from "./results";

function storage(): KV {
  const entries = new Map<string, string>();
  return {
    get: (k) => entries.get(k) ?? null,
    set: (k, v) => {
      entries.set(k, v);
    },
    remove: (k) => {
      entries.delete(k);
    },
  };
}

describe("workflow recovery evaluations", () => {
  it("publishes saved checkpoints and scopes STOP to the accepted workflow", () => {
    const journal = new WorkflowJournal(storage());
    let updates = 0;
    const unsubscribe = subscribeWorkflows(() => { updates++; });
    const run = journal.begin("First task");
    expect(journal.requestStop(run.id)).toBe(true);
    expect(journal.shouldStop(run.id)).toBe(true);
    // An in-flight caller still holds the old object: a later save cannot erase STOP.
    journal.save(run);
    expect(journal.list()[0].cancelRequested).toBe(true);
    run.state = "suspended";
    run.outcome = "cancelled";
    journal.save(run);
    const next = journal.begin("Next task");
    expect(journal.shouldStop(next.id)).toBe(false);
    expect(journal.requestStop(run.id)).toBe(false);
    expect(updates).toBe(5);
    unsubscribe();
  });
  it("does not suspend a live task when React recreates the brain", () => {
    const kv = storage();
    const runtime = new Set<string>();
    const journal = new WorkflowJournal(kv, runtime);
    journal.begin("Operate the phone while the PC connection changes");
    expect(new WorkflowJournal(kv, runtime).recover()).toEqual([]);
    expect(new WorkflowJournal(kv, new Set()).recover()).toHaveLength(1);
  });
  it("preserves completed research and suspends an interrupted write without replay", () => {
    const kv = storage();
    const journal = new WorkflowJournal(kv);
    const run = journal.begin("Research three laptops and save the comparison");
    const result = agentResult(
      {
        ok: true,
        summary: "Comparison",
        data: {
          findings: ["x".repeat(3000), "Final vendor source: https://vendor.example/sku-123"],
        },
      },
      "Research",
      "web_search",
    );
    run.results.push(result);
    run.pending = { id: "save-1", tool: "pc_task", state: "intent_recorded" };
    journal.save(run);
    const restarted = new WorkflowJournal(kv);
    const recovered = restarted.recover();
    expect(recovered[0]).toMatchObject({ state: "suspended", pending: { id: "save-1" } });
    expect(restarted.readResult(run.id, result.result_id)?.findings.at(-1)).toContain("sku-123");
    expect(restarted.readResult("another-workflow", result.result_id)).toBeUndefined();
    expect(restarted.recover()).toEqual([]);
  });

  it("refuses to start work when intent storage fails", () => {
    const kv = storage();
    kv.set = () => {
      throw new Error("disk full");
    };
    expect(() => new WorkflowJournal(kv).begin("Send one message")).toThrow(/checkpoint/);
  });

  it("does not overwrite unreadable pending work", () => {
    const kv = storage();
    kv.set("jarvis.android.workflows.v1", "damaged checkpoint");
    expect(() => new WorkflowJournal(kv).begin("Retry a message")).toThrow();
    expect(kv.get("jarvis.android.workflows.v1")).toBe("damaged checkpoint");
  });
  it("refuses malformed checkpoint shapes without deleting legacy data", () => {
    const kv = storage();
    const raw = JSON.stringify([{ version: 1, id: "opaque", state: "running", results: [], pending: { tool: "send_message" } }]);
    kv.set("jarvis.android.workflows.v1", raw);
    expect(() => new WorkflowJournal(kv).recover()).toThrow(/invalid/);
    expect(kv.get("jarvis.android.workflows.v1")).toBe(raw);
  });

  it("preserves an effect identity across interruption without replaying it", () => {
    const kv = storage();
    const journal = new WorkflowJournal(kv);
    const run = journal.begin("Start a timer");
    const operation = { id: `${run.id}:timer`, key: "a".repeat(64), tool: "set_timer" };
    run.operations = [operation];
    run.pending = { id: operation.id, tool: operation.tool, state: "intent_recorded" };
    journal.save(run);
    const restored = new WorkflowJournal(kv).recover()[0]!;
    expect(restored).toMatchObject({ state: "suspended", operations: [operation], pending: { id: operation.id } });
    expect(restored.results).toEqual([]);
  });
});

describe("journal storage", () => {
  const KEY = "jarvis.android.workflows.v1";
  const stored = (kv: KV) => JSON.parse(kv.get(KEY)!) as Array<{ id: string; objective: string }>;

  it("writes exactly what serialising every record would, while re-serialising only the saved run", () => {
    const kv = storage();
    const journal = new WorkflowJournal(kv);
    const first = journal.begin("First");
    const second = journal.begin("Second");
    first.plan.push("get_weather");
    journal.save(first);
    // The saved run moves to the end, as it always has.
    expect(stored(kv).map((r) => r.objective)).toEqual(["Second", "First"]);
    // Byte for byte what the whole-array JSON.stringify wrote: phones keep reading old journals.
    expect(kv.get(KEY)).toBe(JSON.stringify(stored(kv)));
    second.state = "succeeded";
    journal.save(second);
    expect(kv.get(KEY)).toBe(JSON.stringify(stored(kv)));
    expect(stored(kv).map((r) => r.objective)).toEqual(["First", "Second"]);
  });

  it("picks up a journal written elsewhere instead of overwriting it with a stale copy", () => {
    const kv = storage();
    const mine = new WorkflowJournal(kv);
    const run = mine.begin("Mine");
    // Another journal on the same storage (the Tasks sheet, STOP) saves in between.
    const other = new WorkflowJournal(kv);
    other.begin("Theirs");
    // And something rewrites the key outright.
    const outside = JSON.parse(kv.get(KEY)!);
    outside[1].objective = "Theirs, edited";
    kv.set(KEY, JSON.stringify(outside));
    mine.save(run);
    expect(stored(kv).map((r) => r.objective)).toEqual(["Theirs, edited", "Mine"]);
    expect(mine.list().map((r) => r.objective)).toEqual(["Theirs, edited", "Mine"]);
  });

  it("still prunes successful runs older than 30 days and keeps old suspended work", () => {
    const kv = storage();
    const day = 86400000;
    const old = (id: string, state: string) => ({
      version: 1, id, objective: id, state, updated: Date.now() - 31 * day, plan: [], results: [], pending: null,
    });
    kv.set(KEY, JSON.stringify([old("done long ago", "succeeded"), old("stopped long ago", "suspended")]));
    const journal = new WorkflowJournal(kv);
    journal.begin("Today");
    expect(stored(kv).map((r) => r.objective)).toEqual(["stopped long ago", "Today"]);
    // A second save, from the cached entries, prunes the same way.
    journal.begin("Later today");
    expect(stored(kv).map((r) => r.objective)).toEqual(["stopped long ago", "Today", "Later today"]);
  });

  it("a malformed run is stored as before, and the next read still refuses the journal", () => {
    const kv = storage();
    const journal = new WorkflowJournal(kv);
    const run = journal.begin("Bad key");
    run.operations = [{ id: "x", key: "not-a-hash", tool: "set_timer" }];
    journal.save(run);
    expect(() => journal.list()).toThrow(/invalid/);
    expect(() => journal.begin("Next")).toThrow(/invalid/);
  });

  it("refuses to record a checkpoint that cannot be written, leaving storage as it was", () => {
    const kv = storage();
    const journal = new WorkflowJournal(kv);
    const run = journal.begin("Send one message");
    const before = kv.get(KEY);
    const set = kv.set;
    kv.set = () => {
      throw new Error("disk full");
    };
    run.plan.push("send_message");
    expect(() => journal.save(run)).toThrow(/checkpoint/);
    kv.set = set;
    expect(kv.get(KEY)).toBe(before);
    expect(journal.list()[0].plan).toEqual([]);
  });

  it("begins a run with its tool authority in one write", () => {
    const kv = storage();
    let writes = 0;
    const set = kv.set;
    kv.set = (k, v) => {
      writes++;
      set(k, v);
    };
    const run = new WorkflowJournal(kv).begin("Set a timer", { onlyTools: ["set_timer"], informationOnly: false });
    expect(writes).toBe(1);
    expect(new WorkflowJournal(kv).list()[0]).toMatchObject({ id: run.id, scope: { onlyTools: ["set_timer"] } });
  });

  it("hands every caller its own copy, so changing one without saving changes nothing", () => {
    const kv = storage();
    const journal = new WorkflowJournal(kv);
    journal.begin("Original");
    journal.list()[0].objective = "Changed but never saved";
    expect(journal.list()[0].objective).toBe("Original");
    journal.begin("Another");
    expect(stored(kv)[0].objective).toBe("Original");
  });
});
