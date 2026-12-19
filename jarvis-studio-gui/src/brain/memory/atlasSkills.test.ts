import { beforeEach, describe, expect, it, vi } from "vitest";

// The native trace store (OperatorTraceStore.kt), scripted per test.
const demonstration = vi.hoisted(() => vi.fn());
vi.mock("../platform", () => ({
  workflowRunCommand: vi.fn(),
  demonstrationCommand: demonstration,
}));

import {
  atlasAppCounts,
  atlasSkillFor,
  forgetLearned,
  forgetLearnedLine,
  learnFromTask,
  learnFromTurn,
  skillName,
  withRequest,
} from "./atlasSkills";
import { atlasEnabled, doneLine, setAtlasEnabled } from "./atlas";
import {
  approveFromShadow,
  atlasReadiness,
  listPlaybooks,
  playbooksPromptHint,
  removeWorkflows,
} from "./proceduralLearning";
import { saveDemonstration } from "./demonstration";
import type { OperatorTrace } from "./operatorTraces";
import type { Playbook } from "./proceduralTypes";
import { runWorkflow } from "../tools/handlers/phone";
import type { DispatchDeps } from "../tools/dispatch";

const PKG = "com.example.chat";
const id = (name: string) => `${PKG}:id/${name}`;
const anchor = (name: string, desc = "") => ({
  resourceId: id(name),
  contentDescription: desc,
  count: 1,
});
let n = 0;

/** The operator messaging Dad: search, pick the row that says the name, type, Send
 *  (which the user allowed). Its goal is the model's words, not the user's. */
function trace(overrides: Partial<OperatorTrace> = {}): OperatorTrace {
  const search = anchor("search_input");
  const row = anchor("conversations_row_contact_name");
  const entry = anchor("entry");
  const send = anchor("send", "Send");
  const ev = (kind: string, target: unknown, before: unknown[], risk = "R1") => ({
    kind,
    package: PKG,
    target,
    before,
    risk,
  });
  return {
    id: `tr_${++n}`,
    goal: "Message Dad saying hi there",
    goalSlots: [
      { source: "typed", event: 1, from: 1, to: 2 },
      { source: "typed", event: 4, from: 3, to: 5 },
    ],
    finishedAt: Date.now(),
    source: "trace",
    package: PKG,
    appLabel: "Chat",
    versionCode: 10,
    truncated: false,
    events: [
      ev("set_text", search, [search]),
      ev("set_text", search, [search]),
      {
        ...ev("tap", null, [search, row]),
        textRef: { source: "typed", event: 1, resourceId: row.resourceId, count: 1 },
      },
      ev("tap", entry, [entry, send]),
      ev("set_text", entry, [entry, send]),
      ev("tap", send, [entry, send], "R2"),
    ],
    end: [entry, send],
    ...overrides,
  };
}

/** The native store holds `traces`; deleting one is noted in `deleted`. */
function store(traces: OperatorTrace[]) {
  const deleted: string[] = [];
  demonstration.mockImplementation(async (cmd: string, args?: { id?: string }) => {
    if (cmd === "trace_list")
      return { ok: true, traces: traces.filter((t) => !deleted.includes(t.id)) };
    if (cmd === "trace_delete") {
      deleted.push(String(args?.id));
      return { ok: true };
    }
    return { ok: true };
  });
  return deleted;
}

const REQUEST = "send Dad a note saying hi there";
const noWait = () => Promise.resolve();

describe("App Atlas: learning skills from phone tasks", () => {
  beforeEach(() => {
    demonstration.mockReset();
    removeWorkflows(listPlaybooks().map((p) => p.workflowId));
    setAtlasEnabled(true);
  });

  it("is off by default and learns nothing while off", async () => {
    setAtlasEnabled(false);
    expect(atlasEnabled()).toBe(false);
    store([trace()]);
    expect(await learnFromTask(REQUEST, "Message Dad saying hi there", noWait)).toEqual({
      kind: "off",
    });
    expect(listPlaybooks()).toEqual([]);
  });

  it("takes the template from your own words when every value sits once in them", () => {
    const mine = withRequest(trace(), REQUEST);
    expect(mine?.goal).toBe(REQUEST);
    expect(mine?.goalSlots).toEqual([
      { source: "typed", event: 1, from: 1, to: 2 },
      { source: "typed", event: 4, from: 5, to: 7 },
    ]);
    // "hi there" twice: which one is the message can't be told, so the goal's words stay.
    expect(withRequest(trace(), "hi there Dad, hi there")).toBeNull();
    expect(skillName("send {search_input} a note saying {message}")).toBe("send … a note saying …");
  });

  it("turns a passed task into a candidate that asks before Send and can't run yet", async () => {
    const deleted = store([trace()]);
    const out = await learnFromTask(REQUEST, "Message Dad saying hi there", noWait);
    expect(out.kind).toBe("learned");
    const [skill] = listPlaybooks();
    expect(skill.name).toBe("send … a note saying …");
    expect(skill.atlas?.template).toBe("send {search_input} a note saying {message}");
    expect(skill.brink?.label).toBe("Send");
    expect(skill.status).toBe("candidate");
    expect(skill.enabled).toBe(false);
    // Typed text is never kept: the skill names its values, it doesn't hold them.
    expect(JSON.stringify(skill)).not.toMatch(/hi there|dad/i);
    expect(deleted).toEqual([`tr_${n}`]);
    expect(atlasSkillFor("send Mom a note saying see you soon")).toBeUndefined();
    expect(playbooksPromptHint()).not.toContain(skill.workflowId);
  });

  it("is turned on only by your tap once the slow way matched it, and only while Atlas is on", async () => {
    store([trace()]);
    await learnFromTask(REQUEST, "Message Dad saying hi there", noWait);
    const [{ workflowId }] = listPlaybooks();
    // Not good enough yet: the tap is refused.
    expect(approveFromShadow(workflowId).ok).toBe(false);
    for (let i = 0; i < 3; i++) {
      store([trace({ goal: "Message Mom saying see you" })]);
      const seen = await learnFromTask(
        "send Mom a note saying see you",
        "Message Mom saying see you",
        noWait,
      );
      expect(seen).toEqual({ kind: "observed", workflowId, matched: true });
    }
    const record = atlasReadiness(listPlaybooks()[0]);
    expect(record).toMatchObject({ ready: false, promotable: true, matches: 3, observed: 3 });
    // Matching never turns it on by itself.
    expect(listPlaybooks()[0].status).toBe("candidate");
    expect(approveFromShadow(workflowId).ok).toBe(true);
    expect(listPlaybooks()[0].status).toBe("promoted");
    expect(atlasSkillFor("send Priya a note saying on my way")).toEqual({
      workflowId,
      parameters: { search_input: "Priya", message: "on my way" },
    });
    // Atlas off: back to three test runs, and no request runs it.
    setAtlasEnabled(false);
    expect(atlasSkillFor("send Priya a note saying on my way")).toBeUndefined();
    expect(atlasReadiness(listPlaybooks()[0]).ready).toBe(false);
    expect(listPlaybooks()[0].status).toBe("candidate");
    setAtlasEnabled(true);
    expect(atlasReadiness(listPlaybooks()[0]).ready).toBe(true);
  });

  it("lowers the score when the slow way took another path", async () => {
    store([trace()]);
    await learnFromTask(REQUEST, "Message Dad saying hi there", noWait);
    const other = trace({ goal: "Message Mom saying bye now" });
    // It typed into another box: the same request, another path.
    const box = anchor("compose_box");
    other.events = other.events.map((e, i) =>
      i === 3 || i === 4
        ? { ...(e as object), target: box, before: [box, anchor("send", "Send")] }
        : e,
    );
    store([other]);
    const out = await learnFromTask("send Mom a note saying bye now", other.goal, noWait);
    expect(out).toMatchObject({ kind: "observed", matched: false });
    expect(atlasReadiness(listPlaybooks()[0])).toMatchObject({ matches: 0, observed: 1 });
  });

  it("learns only from the one phone task a turn ran, and only when it passed its check", async () => {
    store([trace()]);
    const call = { name: "phone_task", args: { goal: "Message Dad saying hi there" } };
    expect(
      (await learnFromTurn(REQUEST, [{ ok: true, summary: "Sent", call, data: {} }])).kind,
    ).toBe("no_trace");
    expect(
      (
        await learnFromTurn(REQUEST, [
          { ok: false, summary: "No", call, data: { verificationReceipt: {} } },
        ])
      ).kind,
    ).toBe("no_trace");
    expect(listPlaybooks()).toEqual([]);
  });

  it("never learns a Send in a payment app", async () => {
    const upi = trace({ package: "com.phonepe.app", appLabel: "PhonePe" });
    upi.events = upi.events.map((e) => ({ ...(e as object), package: "com.phonepe.app" }));
    store([upi]);
    expect((await learnFromTask(REQUEST, upi.goal, noWait)).kind).toBe("not_learnable");
    expect(listPlaybooks()).toEqual([]);
  });

  it("forgetting a person or an app reaches learned skills and kept tasks, never a recorded playbook", async () => {
    store([trace()]);
    await learnFromTask(REQUEST, "Message Dad saying hi there", noWait);
    const recorded = saveDemonstration(
      {
        package: "com.google.android.deskclock",
        appLabel: "Clock",
        versionCode: 1,
        truncated: false,
        events: [
          {
            kind: "tap",
            package: "com.google.android.deskclock",
            target: {
              resourceId: "com.google.android.deskclock:id/fab",
              contentDescription: "Add alarm",
              count: 1,
            },
            before: [],
          },
        ],
        end: [],
      },
      "Chat alarm",
      [],
    );
    expect(recorded.ok).toBe(true);
    expect(atlasAppCounts()).toEqual([{ app: "Chat", count: 1 }]);

    const kept = trace({ goal: "Message Dad saying later" });
    const deleted = store([
      kept,
      trace({ goal: "Open settings", package: "com.android.settings" }),
    ]);
    const byPerson = await forgetLearned({
      app: "",
      person: "Dad",
      about: "",
      hours: 0,
      all: false,
    });
    expect(byPerson).toEqual({ skills: 0, traces: 1 });
    expect(deleted).toEqual([kept.id]);

    const byApp = await forgetLearned({ app: "chat", person: "", about: "", hours: 0, all: false });
    expect(byApp.skills).toBe(1);
    expect(listPlaybooks().map((p) => p.name)).toEqual(["Chat alarm"]);
    expect(forgetLearnedLine({ skills: 1, traces: 2 })).toBe(
      "I also forgot 1 learned skill and 2 kept phone tasks.",
    );
    expect(forgetLearnedLine({ skills: 0, traces: 0 })).toBe("");
    // Naming nothing that fits removes nothing.
    expect(await forgetLearned({ app: "", person: "", about: "", hours: 0, all: false })).toEqual({
      skills: 0,
      traces: 0,
    });
  });

  it("a forget that names a kind of log entry leaves learned skills alone", async () => {
    store([trace()]);
    await learnFromTask(REQUEST, "Message Dad saying hi there", noWait);
    const deleted = store([trace({ goal: "Message Dad saying later" })]);
    const calls = { app: "", person: "", about: "", source: "calls", hours: 24, all: false };
    const none = { skills: 0, traces: 0 };
    expect(await forgetLearned(calls)).toEqual(none);
    expect(await forgetLearned({ ...calls, app: "Chat", source: "notifications" })).toEqual(none);
    expect(await forgetLearned({ ...calls, hours: 0, all: true })).toEqual(none);
    expect(deleted).toEqual([]);
    // Nothing but a time span: what was learned in it goes too.
    expect(await forgetLearned({ ...calls, source: "" })).toEqual({ skills: 1, traces: 1 });
  });

  it("learns from a goal longer than the 120 characters a trace keeps", async () => {
    // Native counts each value's place in the whole goal; only its start is stored.
    const goal =
      "Open the Chat app, use the search box to look for Dad, open that conversation once it " +
      "shows up, then write this message in the text box: hi there";
    const words = goal.toLowerCase().match(/[a-z0-9]+/g)!;
    expect(goal.indexOf("hi there")).toBeGreaterThan(120);
    const dad = words.indexOf("dad");
    store([
      trace({
        goal: goal.slice(0, 120),
        goalSlots: [
          { source: "typed", event: 1, from: dad, to: dad + 1 },
          { source: "typed", event: 4, from: words.length - 2, to: words.length },
        ],
      }),
    ]);
    expect((await learnFromTask(REQUEST, goal, noWait)).kind).toBe("learned");
    expect(listPlaybooks()[0].atlas?.template).toBe("send {search_input} a note saying {message}");
  });

  it("says how fast it was and how often it has done it", () => {
    const wf = {
      successHistory: ["a", "b", "c", "d"].map((runId) => ({ runId })),
    } as unknown as Playbook;
    expect(doneLine(wf, 1800)).toBe("Done in 2 s, every step checked. I've done this 4 times.");
    expect(doneLine({ successHistory: [] } as unknown as Playbook, undefined)).toBe(
      "Done, every step checked.",
    );
  });

  it("hands a request back to the model when the skill can't run", async () => {
    setAtlasEnabled(false);
    const deps = { config: {} } as unknown as DispatchDeps;
    const out = await runWorkflow(
      { type: "run_workflow", workflow_id: "wf_gone", parameters: "{}" },
      deps,
    );
    expect(out.ok).toBe(false);
    expect(out.error).toBe("workflow_fallback");
  });
});
