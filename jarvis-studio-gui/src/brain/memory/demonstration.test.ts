import { beforeEach, describe, expect, it, vi } from "vitest";

// The native side (DemoRecorder.kt / WorkflowRunner.kt), scripted per test.
const workflowRun = vi.hoisted(() => vi.fn());
const demonstration = vi.hoisted(() => vi.fn());
vi.mock("../platform", () => ({
  workflowRunCommand: workflowRun,
  demonstrationCommand: demonstration,
}));

import {
  compileDemonstration,
  replayWorkflow,
  saveDemonstration,
  type Recording,
} from "./demonstration";
import { atlasReadiness, listPlaybooks, playbooksPromptHint } from "./proceduralLearning";
import type { StableSelector } from "./proceduralTypes";
import { agentResult } from "../results";
import { runWorkflow } from "../tools/handlers/phone";
import type { DispatchDeps } from "../tools/dispatch";
import { qualifyingSuccesses } from "./proceduralValidation";

const PKG = "com.google.android.deskclock";
const id = (name: string) => `${PKG}:id/${name}`;
let n = 0;

/** Clock: tap +, tap OK on the picker, type a label. */
function recording(): Recording {
  const fab = { resourceId: id("fab"), contentDescription: "Add alarm", count: 1 };
  const ok = { resourceId: id("ok"), contentDescription: "", count: 1 };
  const label = { resourceId: id("edit_label"), contentDescription: "Alarm label", count: 1 };
  return {
    package: PKG,
    appLabel: "Clock",
    versionCode: 100,
    truncated: false,
    events: [
      { kind: "tap", package: PKG, target: fab, before: [fab] },
      { kind: "tap", package: PKG, target: ok, before: [ok] },
      { kind: "set_text", package: PKG, target: label, before: [label] },
    ],
    end: [label],
  };
}

function receipt(runId: string, revision: number) {
  return {
    runId,
    workflowRevision: revision,
    proofDigest: `proof_${runId}_0123456789abcdef`,
    independentlyVerified: true,
    deterministic: true,
    verifier: "native_accessibility",
    executorId: "native_workflow_executor",
    verifierId: "native_postcondition_checker",
    packageName: PKG,
    versionCode: 100,
    versionName: "7.0",
    checkedPostconditions: 99,
  };
}

/** The native replay: env, start, then one status poll with `result`. */
function scriptNative(result: (runId: string, revision: number) => object) {
  let runId = "";
  let revision = 0;
  workflowRun.mockImplementation(async (action: string, options: Record<string, unknown>) => {
    if (action === "env")
      return { ok: true, packageName: PKG, versionCode: 100, versionName: "7.0" };
    if (action === "start") {
      runId = options.runId as string;
      revision = (options.workflow as { revision: number }).revision;
      return { ok: true, summary: "Replay started." };
    }
    if (action === "status") {
      return {
        ok: true,
        done: true,
        runId,
        steps: [{ line: "Open Clock", ok: true }],
        result: result(runId, revision),
      };
    }
    return { ok: true };
  });
}

const save = () => {
  const name = `Label alarm ${++n} ${Date.now()}`;
  const saved = saveDemonstration(recording(), name, [`label alarm ${n}`]);
  expect(saved.problems).toEqual([]);
  expect(saved.ok).toBe(true);
  return saved.workflow!;
};

describe("teaching by demonstration", () => {
  beforeEach(() => workflowRun.mockReset());

  it("compiles a recording to a candidate that can't run on its own yet", () => {
    const compiled = compileDemonstration(recording(), "Label an alarm", []);
    expect(compiled.ok).toBe(true);
    expect(compiled.steps).toEqual([
      "Open Clock",
      "Tap “Add alarm”",
      "Tap “ok”",
      "Type into “Alarm label”",
    ]);
    const wf = save();
    expect(wf.status).toBe("candidate");
    expect(wf.enabled).toBe(false);
    expect(wf.parameters).toEqual([{ name: "alarm_label", type: "text", required: true }]);
    // Nothing about a candidate reaches the model.
    expect(playbooksPromptHint()).not.toContain(wf.workflowId);
  });

  it("records a message playbook that stops before Send and says nothing was sent", async () => {
    const W = "com.whatsapp";
    const search = { resourceId: `${W}:id/search_input`, contentDescription: "", count: 1 };
    const row = { resourceId: `${W}:id/conversations_row_contact_name`, contentDescription: "" };
    const entry = { resourceId: `${W}:id/entry`, contentDescription: "", count: 1 };
    const send = { resourceId: `${W}:id/send`, contentDescription: "Send", count: 1 };
    const r: Recording = {
      package: W,
      appLabel: "WhatsApp",
      versionCode: 100,
      truncated: false,
      events: [
        { kind: "set_text", package: W, target: search, before: [search] },
        // The row was gone before the recorder could read it: named by its words.
        {
          kind: "tap",
          package: W,
          target: null,
          before: [search, { ...row, count: 3 }],
          textRef: { source: "typed", event: 0, resourceId: row.resourceId, count: 1 },
        },
        { kind: "tap", package: W, target: entry, before: [entry, send] },
        { kind: "set_text", package: W, target: entry, before: [entry, send] },
        { kind: "tap", package: W, target: send, before: [entry, send] },
      ],
      end: [entry, send],
    };
    const compiled = compileDemonstration(r, "Message dad", []);
    expect(compiled.problems).toEqual([]);
    expect(compiled.steps.at(-1)).toBe("Leave “Send” for you to press");
    const saved = saveDemonstration(r, `Message dad ${Date.now()}`, []);
    expect(saved.ok).toBe(true);
    const wf = saved.workflow!;
    expect(wf.handoff).toEqual({ label: "Send" });
    expect(JSON.stringify(wf.procedure)).not.toContain("send");
    expect(wf.parameters.map((p) => p.name)).toEqual(["search_input", "message"]);

    workflowRun.mockImplementation(async (action: string, options: Record<string, unknown>) => {
      if (action === "env") return { ok: true, packageName: W, versionCode: 100, versionName: "2" };
      if (action === "start") return { ok: true };
      if (action === "status") {
        const runId = options.runId as string;
        return {
          ok: true,
          done: true,
          steps: [],
          result: {
            ok: true,
            kind: "succeeded",
            summary: "ok",
            receipt: { ...receipt(runId, wf.revision), packageName: W, versionName: "2" },
          },
        };
      }
      return { ok: true };
    });
    const out = await replayWorkflow(
      wf.workflowId,
      { search_input: "Dad", message: "Hi" },
      { mode: "trial" },
    );
    expect(out.summary).toContain("Nothing was sent: “Send” in WhatsApp is left for you to press.");
  });

  it("needs no tap on a field before its typing: a tap that only focused it is never recorded", () => {
    // Android sends no click for the tap that gives a field its focus (lab run 14), and a
    // typing step focuses its own field (setTextIndex).
    const W = "com.whatsapp";
    const at = (id: string, contentDescription = "", count = 1) => ({
      resourceId: `${W}:id/${id}`,
      contentDescription,
      count,
    });
    const find = at("search", "Search");
    const search = at("search_input");
    const row = at("conversations_row_contact_name", "", 4);
    const entry = at("entry");
    const send = at("send", "Send");
    const record = (typed: boolean): Recording => ({
      package: W,
      appLabel: "Lab Messenger",
      versionCode: 1,
      truncated: false,
      events: [
        { kind: "tap", package: W, target: find, before: [find, row] },
        { kind: "set_text", package: W, target: search, before: [search, row] },
        {
          kind: "tap",
          package: W,
          // Gone before it could be read; half a name ("Pap") matches no row's words.
          target: null,
          before: [search, row],
          ...(typed && {
            textRef: { source: "typed" as const, event: 1, resourceId: row.resourceId, count: 1 },
          }),
        },
        { kind: "set_text", package: W, target: entry, before: [entry, send] },
        { kind: "tap", package: W, target: send, before: [entry, send] },
      ],
      end: [entry, send],
    });
    const whole = compileDemonstration(record(true), "Lab Messenger", []);
    expect(whole.problems).toEqual([]);
    expect(whole.steps).toEqual([
      "Open Lab Messenger",
      "Tap “Search”",
      "Type into “search input”",
      "Tap the “conversations row contact name” row that says your search input",
      "Type into “entry”",
      "Leave “Send” for you to press",
    ]);
    const half = compileDemonstration(record(false), "Lab Messenger", []);
    expect(half.ok).toBe(false);
    expect(half.problems).toHaveLength(1);
    expect(half.problems[0]).toMatch(/^Step 4: .*type its full name/);
  });

  it("refuses an unlearnable recording with the reasons", () => {
    const r = recording();
    (r.events[1] as { password: boolean }).password = true;
    const saved = saveDemonstration(r, "Label an alarm", []);
    expect(saved.ok).toBe(false);
    expect(saved.summary).toContain("password field");
  });

  it("promotes only after three verified replays, and only then offers it to the model", async () => {
    const wf = save();
    scriptNative((runId, revision) => ({
      ok: true,
      kind: "succeeded",
      summary: "ok",
      receipt: receipt(runId, revision),
    }));
    // Not promoted yet: the model's path refuses without touching the phone's screen.
    const early = await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "promoted" });
    expect(early.ok).toBe(false);
    expect(workflowRun).not.toHaveBeenCalledWith("start", expect.anything());

    const steps: string[] = [];
    for (let i = 0; i < 3; i++) {
      const out = await replayWorkflow(
        wf.workflowId,
        { alarm_label: "Gym" },
        { mode: "trial", onStep: (l) => steps.push(l) },
      );
      expect(out.ok).toBe(true);
      expect(out.promoted).toBe(i === 2);
    }
    expect(steps).toEqual(["Open Clock", "Open Clock", "Open Clock"]);
    expect(listPlaybooks().find((p) => p.workflowId === wf.workflowId)?.status).toBe("promoted");
    expect(playbooksPromptHint()).toContain(wf.workflowId);
    const run = await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "promoted" });
    expect(run.ok).toBe(true);
  });

  it("a receipt that checked too few postconditions doesn't count", async () => {
    const wf = save();
    scriptNative((runId, revision) => ({
      ok: true,
      kind: "succeeded",
      summary: "ok",
      receipt: { ...receipt(runId, revision), checkedPostconditions: 1 },
    }));
    const out = await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    expect(out.ok).toBe(false);
    expect(out.summary).toContain("doesn't count");
  });

  /** The label box, as stored, and as a replay finds it once its description changed. */
  const from: StableSelector = {
    packageName: PKG,
    resourceId: id("edit_label"),
    contentDescription: "Alarm label",
  };
  const to: StableSelector = { packageName: PKG, resourceId: id("edit_label") };
  const repairedRun = () => ({
    ok: true,
    kind: "repaired",
    summary: "Clock had changed, so I repaired 1 step and every result was checked.",
    repairs: [{ stepId: "check", how: "relaxed", from, to }],
  });
  const stored = (workflowId: string) => listPlaybooks().find((p) => p.workflowId === workflowId)!;

  it("keeps a repair everywhere the replay used it, also one made by a step's check", async () => {
    const wf = save();
    // The box is one step's expected result and the next step's target.
    expect(JSON.stringify(wf.procedure).match(/Alarm label/g)!.length).toBeGreaterThan(1);
    scriptNative(repairedRun);
    const out = await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    expect(out.summary).toContain("I kept the repair as a new version");
    const healed = stored(wf.workflowId);
    expect(healed.revision).toBe(wf.revision + 1);
    expect(JSON.stringify([healed.preconditions, healed.procedure])).not.toContain("Alarm label");
    expect(JSON.stringify(healed.procedure)).toContain(id("edit_label"));
  });

  it("counts repairs in a row: a clean run starts the count over", async () => {
    const wf = save();
    const run = () => replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    for (let i = 1; i <= 2; i++) {
      scriptNative(repairedRun);
      await run();
      expect(stored(wf.workflowId).atlas?.healedFrom?.heals).toBe(i);
    }
    scriptNative((runId, revision) => ({
      ok: true,
      kind: "succeeded",
      summary: "ok",
      receipt: receipt(runId, revision),
    }));
    expect((await run()).ok).toBe(true);
    expect(stored(wf.workflowId).atlas?.healedFrom).toBeUndefined();
    expect(atlasReadiness(stored(wf.workflowId)).heals).toBe(0);
  });

  it("reports a Send that was pressed but not seen to work as unknown, not as a failure", async () => {
    const wf = save();
    scriptNative((runId, revision) => ({
      ok: true,
      kind: "succeeded",
      summary: "ok",
      receipt: receipt(runId, revision),
    }));
    for (let i = 0; i < 3; i++)
      await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    const spec = {
      type: "run_workflow",
      workflow_id: wf.workflowId,
      parameters: '{"alarm_label":"Gym"}',
    };
    const deps = { config: {} } as unknown as DispatchDeps;
    scriptNative(() => ({
      ok: false,
      kind: "brink_unverified",
      brink: "unverified",
      summary: "I pressed “Send”, but couldn't confirm it went through.",
    }));
    const unknown = await runWorkflow(spec, deps);
    expect(unknown).toMatchObject({ ok: false, data: { acted: true } });
    expect(agentResult(unknown, "", "run_workflow").status).toBe("unverified");
    // The press itself failed: nothing was sent, so nothing is unknown.
    scriptNative(() => ({
      ok: false,
      kind: "brink_failed",
      brink: "failed",
      summary: "I couldn't press “Send”. Nothing was sent.",
    }));
    const failed = await runWorkflow(spec, deps);
    expect(failed.data).toBeUndefined();
    expect(agentResult(failed, "", "run_workflow").status).toBe("failed");
  });

  it("reports a replay whose every step was checked as done, not as unconfirmed", async () => {
    const wf = save();
    const good = (runId: string, revision: number) => ({
      ok: true,
      kind: "succeeded",
      summary: "ok",
      receipt: receipt(runId, revision),
    });
    scriptNative(good);
    for (let i = 0; i < 3; i++)
      await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    const run = async () =>
      agentResult(
        await runWorkflow(
          {
            type: "run_workflow",
            workflow_id: wf.workflowId,
            parameters: '{"alarm_label":"Gym"}',
          },
          { config: {} } as unknown as DispatchDeps,
        ),
        "",
        "run_workflow",
      );
    // Lab run 12: the Send went through, and the chat said "Completion could not be verified".
    const done = await run();
    expect(done).toMatchObject({ ok: true, status: "succeeded" });
    expect(done.summary).toMatch(/^Done/);
    // Another run's receipt proves nothing about this one.
    scriptNative((_runId, revision) => good("run_of_another_day", revision));
    expect((await run()).status).not.toBe("succeeded");
  });

  it("a name that isn't in the app's list leaves the workflow on and lets the operator look", async () => {
    const wf = save();
    scriptNative(() => ({
      ok: false,
      kind: "not_found",
      summary: "“Lin Sparrow” isn't on screen in Clock, so I picked nothing.",
    }));
    const out = await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    expect(out).toMatchObject({ ok: false, fallback: true });
    expect(out.summary).toBe("“Lin Sparrow” isn't on screen in Clock, so I picked nothing.");
    const kept = listPlaybooks().find((p) => p.workflowId === wf.workflowId)!;
    expect(kept.status).toBe("candidate");
    expect(kept.failureHistory).toHaveLength(0);
  });

  it("drift turns the workflow off", async () => {
    const wf = save();
    scriptNative(() => ({
      ok: false,
      kind: "drift",
      driftReason: "selector_missing",
      summary: "Tap “Add alarm”: it isn't on screen any more",
    }));
    const out = await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    expect(out.ok).toBe(false);
    expect(out.summary).toContain("record it again");
    expect(listPlaybooks().find((p) => p.workflowId === wf.workflowId)?.status).toBe("disabled");
  });

  it("recording a disabled workflow again starts it over as a fresh candidate", async () => {
    const wf = save();
    scriptNative((runId, revision) => ({
      ok: true,
      kind: "succeeded",
      summary: "ok",
      receipt: receipt(runId, revision),
    }));
    await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    scriptNative(() => ({ ok: false, kind: "drift", driftReason: "ui_drift", summary: "changed" }));
    await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    expect(listPlaybooks().find((p) => p.workflowId === wf.workflowId)?.status).toBe("disabled");

    const again = saveDemonstration(recording(), wf.name, []);
    expect(again.ok).toBe(true);
    const same = listPlaybooks().filter((p) => p.name === wf.name);
    expect(same).toHaveLength(1);
    expect(same[0]!.status).toBe("candidate");
    expect(same[0]!.revision).toBe(wf.revision + 1);
    // The old revision's run doesn't count toward the new one.
    expect(qualifyingSuccesses(same[0]!)).toHaveLength(0);
  });

  it("an app older than the recording is refused before anything runs", async () => {
    const wf = save();
    workflowRun.mockImplementation(async (action: string) =>
      action === "env"
        ? { ok: true, packageName: PKG, versionCode: 99, versionName: "6.9" }
        : { ok: true },
    );
    const out = await replayWorkflow(wf.workflowId, { alarm_label: "Gym" }, { mode: "trial" });
    expect(out.ok).toBe(false);
    expect(workflowRun).not.toHaveBeenCalledWith("start", expect.anything());
  });
});
