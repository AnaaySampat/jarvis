import { describe, expect, it } from "vitest";
import { reduceAgentEvent, stepIcon } from "./agentActivity";

describe("agent activity steps", () => {
  it("keeps each step's code, and picks its icon from that code alone", () => {
    let feed = reduceAgentEvent([], { event: "agent_task", data: { id: "t", goal: "g" } });
    for (const [kind, line, ok] of [
      ["plan", "plan: open Clock", true],
      ["tap", "tap[3] — ok", true],
      ["type", "type — failed: no field", false],
      [undefined, "clicked the search box", true],
    ])
      feed = reduceAgentEvent(feed, { event: "agent_step", data: { id: "t", kind, line, ok } });
    const steps = feed[0].items;
    expect(steps.map((s) => s.step)).toEqual(["plan", "tap", "type", undefined]);
    // A failed step is ✕ whatever it was; a line with no code is a plain dot, even when
    // its words name an action ("clicked").
    expect(steps.map(stepIcon)).toEqual(["🧭", "🖱", "✕", "•"]);
  });

  it("keeps a phone task's plan as its steps, the latest replacing the last", () => {
    let feed = reduceAgentEvent([], { event: "agent_task", data: { id: "t", goal: "g" } });
    feed = reduceAgentEvent(feed, { event: "agent_plan", data: { id: "t", plan: ["a", "b"] } });
    feed = reduceAgentEvent(feed, { event: "agent_plan", data: { id: "t", plan: ["c", 4, "d"] } });
    expect(feed[0].outline).toEqual(["c", "d"]);
    expect(feed[0].items).toEqual([]);
    expect(reduceAgentEvent(feed, { event: "agent_plan", data: { id: "t" } })).toBe(feed);
  });
});
