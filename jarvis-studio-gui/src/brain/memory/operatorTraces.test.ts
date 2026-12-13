import { beforeEach, describe, expect, it, vi } from "vitest";

// The native trace store (OperatorTraceStore.kt), scripted per test.
const demonstration = vi.hoisted(() => vi.fn());
vi.mock("../platform", () => ({
  workflowRunCommand: vi.fn(),
  demonstrationCommand: demonstration,
}));

import {
  assessTraces,
  coverageLine,
  defaultPlaybookName,
  listTraces,
  makePlaybookFromTrace,
  setTracing,
  traceStatus,
  type OperatorTrace,
} from "./operatorTraces";
import { listPlaybooks } from "./proceduralLearning";

const PKG = "com.example.contacts";
const id = (name: string) => `${PKG}:id/${name}`;
let n = 0;

/** Open Contacts, search for a name, tap the row that says it (every row shares an id). */
function trace(overrides: Partial<OperatorTrace> = {}): OperatorTrace {
  const search = { resourceId: id("search_src_text"), contentDescription: "Search", count: 1 };
  const row = { resourceId: id("contact_row"), contentDescription: "", count: 4 };
  return {
    id: `tr_${++n}`,
    goal: "open Contacts and find Mom",
    finishedAt: 1_000 + n,
    source: "trace",
    package: PKG,
    appLabel: "Contacts",
    versionCode: 10,
    truncated: false,
    events: [
      { kind: "open_app", package: PKG, before: [], risk: "R0" },
      { kind: "set_text", package: PKG, target: search, before: [search], risk: "R1" },
      {
        kind: "tap",
        package: PKG,
        target: row,
        before: [search, row],
        risk: "R1",
        textRef: { source: "typed", event: 1, resourceId: id("contact_name"), count: 1 },
      },
    ],
    end: [{ resourceId: id("details_header"), contentDescription: "", count: 1 }],
    ...overrides,
  };
}

describe("learning from phone tasks", () => {
  beforeEach(() => demonstration.mockReset());

  it("reads the switch, off until turned on, and nothing off the phone", async () => {
    demonstration.mockResolvedValueOnce({ ok: true, enabled: false, count: 0 });
    expect(await traceStatus()).toEqual({ enabled: false, count: 0, available: true });
    demonstration.mockResolvedValueOnce(null);
    expect(await traceStatus()).toEqual({ enabled: false, count: 0, available: false });
    demonstration.mockResolvedValueOnce({ ok: true, summary: "On." });
    expect((await setTracing(true)).ok).toBe(true);
    expect(demonstration).toHaveBeenLastCalledWith("trace_config", { enabled: true });
    demonstration.mockResolvedValueOnce(null);
    expect((await setTracing(true)).ok).toBe(false);
  });

  it("lists well-formed traces newest first", async () => {
    const older = trace({ finishedAt: 1 });
    const newer = trace({ finishedAt: 2, appLabel: "" });
    demonstration.mockResolvedValueOnce({ ok: true, traces: [older, { junk: true }, newer] });
    const list = await listTraces();
    expect(list.map((t) => t.id)).toEqual([newer.id, older.id]);
    expect(list[0].appLabel).toBe(PKG);
  });

  it("says how many recent tasks could become playbooks, and why the others can't", () => {
    const risky = trace();
    (risky.events[2] as { risk: string }).risk = "R2";
    const assessed = assessTraces([trace(), risky]);
    expect(assessed[0].compiled.ok).toBe(true);
    expect(assessed[0].compiled.steps).toEqual([
      "Open Contacts",
      "Type into “Search”",
      "Tap the “contact name” row that says your search",
    ]);
    expect(assessed[1].compiled.ok).toBe(false);
    expect(assessed[1].compiled.problems[0]).toContain("needed your OK");
    expect(coverageLine(assessed)).toBe("1 of 2 recent phone tasks could become a playbook.");
    expect(coverageLine([])).toContain("No phone tasks kept yet");
    expect(coverageLine([assessed[1]])).toBe(
      "Your 1 recent phone task can't become a playbook yet.",
    );
  });

  it("makes a candidate playbook from a trace and forgets the trace", async () => {
    demonstration.mockResolvedValue({ ok: true });
    const t = trace();
    const name = `Find a contact ${Date.now()}`;
    const out = await makePlaybookFromTrace(t, name, ["find a contact"]);
    expect(out.problems).toEqual([]);
    expect(out.ok).toBe(true);
    expect(demonstration).toHaveBeenCalledWith("trace_delete", { id: t.id });
    const saved = listPlaybooks().find((p) => p.name === name)!;
    // A candidate like a recorded playbook: three verified test runs before it runs alone.
    expect(saved.status).toBe("candidate");
    expect(saved.enabled).toBe(false);
    expect(saved.procedure[2].selector).toEqual({
      packageName: PKG,
      resourceId: id("contact_name"),
      textEquals: { parameter: "search" },
    });
    // Only parameter names and anchors: no words from the screen, no typed value.
    expect(JSON.stringify(saved)).not.toMatch(/mom/i);
  });

  it("keeps a trace that couldn't become a playbook", async () => {
    demonstration.mockResolvedValue({ ok: true });
    const t = trace();
    (t.events[1] as { password: boolean }).password = true;
    const out = await makePlaybookFromTrace(t, `Nope ${Date.now()}`, []);
    expect(out.ok).toBe(false);
    expect(out.summary).toContain("password");
    expect(demonstration).not.toHaveBeenCalledWith("trace_delete", expect.anything());
  });

  it("names a playbook after the goal's first line", () => {
    expect(defaultPlaybookName(trace({ goal: "  call   Mom\nthen text her" }))).toBe("call Mom");
    expect(defaultPlaybookName(trace({ goal: "" }))).toBe("Task in Contacts");
    expect(defaultPlaybookName(trace({ goal: "x".repeat(200) }))).toHaveLength(80);
  });
});
