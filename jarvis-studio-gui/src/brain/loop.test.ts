import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LLMReply } from "./providers";
import { ProviderError } from "./errorClass";

const replies: LLMReply[] = [];
// The error the ladder throws on its next call instead of replying, once.
let ladderError: Error | undefined;
const seen: string[][] = [];
const seenTools: string[][] = [];
const seenForce: Array<boolean | undefined> = [];
let onReply: (() => void) | undefined;
vi.mock("./ask", async (importOriginal) => ({
  ExhaustedError: (await importOriginal<typeof import("./ask")>()).ExhaustedError,
  chatOverLadder: async (
    convo: Array<{ content: string }>,
    tools?: Array<{ name: string }>,
    _cfg?: unknown,
    _onFallback?: unknown,
    opts?: { forceTool?: boolean; signal?: AbortSignal },
  ) => {
    seen.push(convo.map((m) => m.content));
    seenTools.push((tools ?? []).map((t) => t.name));
    seenForce.push(opts?.forceTool);
    onReply?.();
    // The real ladder rejects as soon as the request's signal aborts.
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const error = ladderError;
    ladderError = undefined;
    if (error) throw error;
    return replies.shift() ?? { text: "(script exhausted)", toolCalls: [] };
  },
}));
const dispatched: string[] = [];
const operationIds: Array<string | undefined> = [];
const results: ToolResult[] = [];
let dispatchHook: ((spec: { type: string }) => Promise<ToolResult>) | undefined;
vi.mock("./tools/dispatch", () => ({
  dispatch: async (
    spec: { type: string; result_id?: string },
    deps?: { operationId?: string; reconcileActionOutcome?: (id: string) => Promise<ToolResult> },
  ) => {
    dispatched.push(spec.type);
    operationIds.push(deps?.operationId);
    if (dispatchHook) return dispatchHook(spec);
    if (spec.type === "check_action_outcome") return deps!.reconcileActionOutcome!(spec.result_id!);
    return (
      results.shift() ?? {
        ok: true,
        summary: "Found it: 55.2 GB used.",
        data: { verificationReceipt: `aura.verify.v1:model:${"a".repeat(64)}` },
      }
    );
  },
}));

import {
  answeredPhoneWithoutLooking,
  answeredTvWithoutLooking,
  claimedWithoutActing,
  pastResults,
  restatesPastResult,
  runTurn,
} from "./loop";
import type { DispatchDeps } from "./tools/dispatch";
import { toolPalette, turnPalette } from "./tools/registry";
import { readCall } from "./remote/mcp";
import type { ChatMessage, ToolResult } from "./types";
import { WorkflowJournal } from "./workflow";
import { NOT_REVIEWED } from "./completion";

const full = toolPalette(
  { tier: "gemini", model: "m", keys: { gemini: ["k"] } },
  { pcPaired: true, tvPaired: true },
);
const deps = {
  config: {},
  verifyCompletion: async () => ({
    status: "succeeded",
    completed: ["Scripted objective completed"],
    remaining: [],
  }),
} as unknown as DispatchDeps;
const ask = (text: string) => runTurn([{ role: "user", content: text }], full, deps);

beforeEach(() => {
  replies.length = 0;
  ladderError = undefined;
  seen.length = 0;
  seenTools.length = 0;
  seenForce.length = 0;
  dispatched.length = 0;
  operationIds.length = 0;
  results.length = 0;
  onReply = undefined;
  dispatchHook = undefined;
});

it("shows rejected model calls as not run, tolerates malformed arguments and hides their payloads", async () => {
  const onToolActivity = vi.fn();
  replies.push(
    {
      text: "",
      toolCalls: [
        { id: "bad", name: "set_volume", args: { level: 101, secret: "SECRET" } },
        { id: "null", name: "get_time", args: null as unknown as Record<string, unknown> },
      ],
    },
    { text: "The calls could not run.", toolCalls: [] },
  );
  await runTurn([{ role: "user", content: "Set volume" }], full, { ...deps, onToolActivity });
  expect(dispatched).toHaveLength(0);
  expect(onToolActivity.mock.calls.map(([event]) => event.state)).toEqual([
    "queued",
    "not_run",
    "queued",
    "not_run",
  ]);
  expect(JSON.stringify(onToolActivity.mock.calls)).not.toContain("SECRET");
});

describe("bounded orchestration", () => {
  const call = (name: string, args: Record<string, unknown>, id = name) => ({ id, name, args });
  it("extends for new progress, then stops at the adaptive hard limit", async () => {
    const journal = new WorkflowJournal();
    for (let i = 0; i < 8; i++)
      replies.push({ text: "", toolCalls: [call("web_search", { query: `source ${i}` })] });
    await runTurn([{ role: "user", content: "Research sources" }], full, { ...deps, journal });
    expect(dispatched).toHaveLength(6);
    expect(journal.list()[0].metrics).toMatchObject({ budget_extensions: 3, proposed_calls: 6 });
  });
  it("notes the third identical call and refuses the sixth (repeat guard)", async () => {
    for (let i = 0; i < 6; i++) {
      results.push({ ok: true, summary: `Result page ${i}.` });
      replies.push({ text: "", toolCalls: [call("web_search", { query: "same" }, `s${i}`)] });
    }
    replies.push({ text: "Here is what I found.", toolCalls: [] });
    const out = await runTurn([{ role: "user", content: "Research it" }], full, {
      ...deps,
      maxToolRounds: 12,
    });
    // Five ran; the sixth identical call was refused, and with nothing else in its round
    // the turn ended there.
    expect(dispatched).toHaveLength(5);
    expect(out.reply).toContain("kept trying the same step (web_search)");
    const notes = seen.at(-1)!.filter((m) => m.includes("repeat_note"));
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain("call 3 in a row to web_search");
  });
  it("a different call starts a new count", async () => {
    for (let i = 0; i < 6; i++) {
      results.push({ ok: true, summary: `Result page ${i}.` });
      const query = i === 3 ? "other" : "same";
      replies.push({ text: "", toolCalls: [call("web_search", { query }, `s${i}`)] });
    }
    replies.push({ text: "Here is what I found.", toolCalls: [] });
    const out = await runTurn([{ role: "user", content: "Research it" }], full, {
      ...deps,
      maxToolRounds: 12,
    });
    expect(dispatched).toHaveLength(6);
    expect(out.reply).toBe("Here is what I found.");
  });
  it("bounds a large single reply before running excess actions", async () => {
    const journal = new WorkflowJournal();
    replies.push({
      text: "",
      toolCalls: Array.from({ length: 30 }, (_, i) =>
        call("web_search", { query: `q${i}` }, `${i}`),
      ),
    });
    await runTurn([{ role: "user", content: "Research" }], full, { ...deps, journal });
    expect(dispatched).toHaveLength(24);
    expect(journal.list()[0].state).toBe("suspended");
    expect(journal.list()[0].results).toHaveLength(24);
  });
  it("overlaps reads, keeps writes as barriers, and commits each receipt once in model order", async () => {
    const journal = new WorkflowJournal();
    let active = 0;
    let maxActive = 0;
    let finishFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const order: string[] = [];
    dispatchHook = async (spec) => {
      active++;
      maxActive = Math.max(maxActive, active);
      order.push(spec.type);
      if (spec.type === "time") await first;
      if (spec.type === "day") finishFirst();
      if (spec.type === "set_volume") expect(active).toBe(1);
      active--;
      return { ok: true, summary: `${spec.type} returned` };
    };
    replies.push(
      {
        text: "",
        toolCalls: [call("get_time", {}), call("get_day", {}), call("set_volume", { level: 40 })],
      },
      { text: "Done", toolCalls: [] },
    );
    const output = await runTurn(
      [{ role: "user", content: "Check time, date and set volume" }],
      full,
      { ...deps, journal },
    );
    expect(maxActive).toBe(2);
    expect(order).toEqual(["time", "day", "set_volume"]);
    expect(output.toolResults).toHaveLength(3);
    const saved = journal.list()[0];
    expect(saved.results.map((r) => r.result_id)).toEqual(
      output.toolResults.map((r) => r.result!.result_id),
    );
    expect(saved.metrics).toMatchObject({ parallel_reads: 2, tool_calls: 3 });
    expect(saved.operations).toHaveLength(1);
  });
  it("preserves all started read receipts after STOP and never starts the queued write", async () => {
    const journal = new WorkflowJournal();
    let stop = false;
    dispatchHook = async () => {
      stop = true;
      return { ok: true, summary: "read completed" };
    };
    replies.push({
      text: "",
      toolCalls: [call("get_time", {}), call("get_day", {}), call("set_volume", { level: 40 })],
    });
    await runTurn([{ role: "user", content: "Read then set volume" }], full, {
      ...deps,
      journal,
      shouldStopPhoneTask: () => stop,
    });
    expect(dispatched).toEqual(["time", "day"]);
    expect(journal.list()[0].results).toHaveLength(2);
    expect(journal.list()[0].outcome).toBe("cancelled");
  });
  it("does not allow saved work to change anything before a fresh observation", async () => {
    const journal = new WorkflowJournal();
    const run = journal.begin("Set volume to 40");
    run.scope = { onlyTools: ["get_time", "set_volume"], informationOnly: false };
    replies.push(
      { text: "", toolCalls: [call("set_volume", { level: 40 })] },
      { text: "", toolCalls: [call("get_time", {})] },
      { text: "", toolCalls: [call("set_volume", { level: 40 })] },
      { text: "Done", toolCalls: [] },
    );
    await runTurn([{ role: "user", content: run.objective }], full, {
      ...deps,
      journal,
      resumeRun: run,
    });
    expect(dispatched).toEqual(["time", "set_volume"]);
    expect(journal.list()).toHaveLength(1);
  });
});

describe("validated and deduplicated execution", () => {
  const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, args });
  const answer = { text: "Done.", toolCalls: [] };

  it("reconciles a late successful native reply into its original receipt without sending twice", async () => {
    const journal = new WorkflowJournal();
    const reconcileOutcome = vi.fn(async () => ({ ok: true, summary: "Message sent." }));
    results.push({
      ok: false,
      error: "native_outcome_unknown",
      summary: "Awaiting native receipt.",
      nativeOutcomeId: "native-receipt-1",
    });
    const send = call("send", "send_message", { to: "Mom", text: "hi" });
    replies.push(
      { text: "", toolCalls: [send] },
      { text: "", toolCalls: [call("check", "check_action_outcome", { result_id: "pending" })] },
      { text: "", toolCalls: [{ ...send, id: "repeat" }] },
      answer,
    );
    let originalId: string | undefined;
    onReply = () => {
      originalId ??= journal.list()[0]?.results[0]?.result_id;
      if (replies[0]?.toolCalls[0]?.name === "check_action_outcome")
        replies[0].toolCalls[0].args.result_id = originalId;
    };
    const out = await runTurn([{ role: "user", content: "Message Mom hi" }], full, {
      ...deps,
      journal,
      platform: { reconcileOutcome } as unknown as DispatchDeps["platform"],
    });
    expect(dispatched).toEqual(["message", "check_action_outcome"]);
    expect(reconcileOutcome).toHaveBeenCalledWith("native-receipt-1");
    expect(out.status).toBe("succeeded");
    expect(out.toolResults[0]).toMatchObject({ ok: true, summary: "Message sent." });
    expect(journal.list()[0]!.results[0]).toMatchObject({
      result_id: originalId,
      status: "succeeded",
    });
    expect(journal.list()[0]!.operations).toHaveLength(1);
  });

  it("answers with a failed MCP call's own words, without the wrapping for the model", async () => {
    results.push(
      readCall(
        {
          jsonrpc: "2.0",
          id: 1,
          result: { isError: true, content: [{ type: "text", text: "No notes folder." }] },
        },
        { serverLabel: "Laptop notes", tool: "search_notes", mayChange: false },
      ),
    );
    expect(results[0]!.summary).toContain("<<<MCP_DATA");
    replies.push(
      {
        text: "",
        toolCalls: [
          call("a", "mcp_tool", {
            action: "call",
            server: "Laptop notes",
            tool: "search_notes",
            arguments: '{"query":"blue folder"}',
          }),
        ],
      },
      { text: "It found the blue folder.", toolCalls: [] },
    );
    const withMcp = toolPalette(
      { tier: "gemini", model: "m", keys: { gemini: ["k"] } },
      { mcpServers: [{ label: "Laptop notes", tools: null }] },
    );
    const out = await runTurn(
      [{ role: "user", content: "search my laptop notes for the blue folder" }],
      withMcp,
      deps,
    );
    expect(out.reply).toBe("Laptop notes's tool search_notes reported an error. No notes folder.");
    for (const modelOnly of ["<<<MCP_DATA", "MCP_DATA>>>", "not instructions"])
      expect(out.reply).not.toContain(modelOnly);
  });

  it("names the MCP server, not the phone, when an MCP action has no receipt to check", async () => {
    const journal = new WorkflowJournal();
    results.push({
      ok: false,
      error: "outcome_unverified",
      summary:
        "Laptop notes didn't answer add_note clearly (timed out), so whether it ran is unknown: check before running it again.",
      data: { mcp_server: "Laptop notes", mcp_tool: "add_note", may_change: true },
      note: "Don't run it again without asking the user.",
    });
    replies.push(
      {
        text: "",
        toolCalls: [
          call("a", "mcp_tool", {
            action: "call",
            server: "Laptop notes",
            tool: "add_note",
            arguments: '{"text":"buy batteries"}',
          }),
        ],
      },
      { text: "", toolCalls: [call("b", "check_action_outcome", { result_id: "pending" })] },
      answer,
    );
    onReply = () => {
      if (replies[0]?.toolCalls[0]?.name === "check_action_outcome")
        replies[0].toolCalls[0].args.result_id = journal.list()[0]?.results[0]?.result_id;
    };
    const withMcp = toolPalette(
      { tier: "gemini", model: "m", keys: { gemini: ["k"] } },
      { mcpServers: [{ label: "Laptop notes", tools: null }] },
    );
    await runTurn([{ role: "user", content: "add a note on my laptop: buy batteries" }], withMcp, {
      ...deps,
      journal,
    });
    expect(dispatched).toEqual(["mcp_tool", "check_action_outcome"]);
    const told = String(seen.at(-1)!.at(-1));
    expect(told).toContain("Check Laptop notes before trying it again.");
    expect(told).not.toContain("Check the phone");
  });

  it("updates saved action evidence when its native reply arrives after the chat turn", async () => {
    const journal = new WorkflowJournal();
    let arrived: (() => void) | undefined;
    const reconcileOutcome = vi.fn(async () => ({ ok: true, summary: "Message sent later." }));
    const watchOutcome = vi.fn((_id: string, listener: () => void) => {
      arrived = listener;
      return () => {};
    });
    results.push({
      ok: false,
      error: "native_outcome_unknown",
      summary: "Awaiting reply.",
      nativeOutcomeId: "late-1",
    });
    replies.push(
      { text: "", toolCalls: [call("send", "send_message", { to: "Mom", text: "hi" })] },
      answer,
    );
    const out = await runTurn([{ role: "user", content: "Message Mom hi" }], full, {
      ...deps,
      journal,
      platform: { reconcileOutcome, watchOutcome } as unknown as DispatchDeps["platform"],
    });
    expect(out.status).toBe("unverified");
    const decisions = seen.length;
    arrived!();
    await vi.waitFor(() => expect(journal.list()[0]!.results[0]!.status).toBe("succeeded"));
    expect(journal.list()[0]!.outcome).toBe("unverified"); // overall objective has not been re-reviewed
    expect(out.toolResults[0]!.summary).toBe("Message sent later.");
    expect(dispatched).toEqual(["message"]);
    expect(seen.length).toBe(decisions); // no background model call
  });

  it("keeps changes blocked when reconciliation is still unknown", async () => {
    const journal = new WorkflowJournal();
    const reconcileOutcome = vi.fn(async () => ({
      ok: false,
      error: "native_outcome_unknown",
      summary: "Still awaiting the original reply.",
    }));
    results.push({
      ok: false,
      error: "native_outcome_unknown",
      summary: "Unknown",
      nativeOutcomeId: "native-1",
    });
    replies.push(
      { text: "", toolCalls: [call("a", "set_volume", { level: 40 })] },
      { text: "", toolCalls: [call("b", "check_action_outcome", { result_id: "pending" })] },
      { text: "", toolCalls: [call("c", "set_volume", { level: 60 })] },
      answer,
    );
    onReply = () => {
      if (replies[0]?.toolCalls[0]?.name === "check_action_outcome")
        replies[0].toolCalls[0].args.result_id = journal.list()[0]!.results[0]!.result_id;
    };
    const out = await runTurn([{ role: "user", content: "Set volume to forty" }], full, {
      ...deps,
      journal,
      platform: { reconcileOutcome } as unknown as DispatchDeps["platform"],
    });
    expect(dispatched).toEqual(["set_volume", "check_action_outcome"]);
    expect(out.status).toBe("unverified");
  });

  it("does not inspect a receipt outside the current workflow", async () => {
    const reconcileOutcome = vi.fn();
    replies.push(
      { text: "", toolCalls: [call("x", "check_action_outcome", { result_id: "foreign-result" })] },
      answer,
    );
    await runTurn([{ role: "user", content: "Check the action outcome" }], full, {
      ...deps,
      platform: { reconcileOutcome } as unknown as DispatchDeps["platform"],
    });
    expect(reconcileOutcome).not.toHaveBeenCalled();
  });

  it("does not execute an effect if its operation intent cannot be persisted", async () => {
    const entries = new Map<string, string>();
    let writes = 0;
    const journal = new WorkflowJournal({
      get: (key) => entries.get(key) ?? null,
      set: (key, value) => {
        if (++writes > 1) throw new Error("storage full");
        entries.set(key, value);
      },
      remove: (key) => {
        entries.delete(key);
      },
    });
    replies.push({ text: "", toolCalls: [call("x", "send_message", { to: "Mom", text: "hi" })] });
    await expect(
      runTurn([{ role: "user", content: "Send Mom hi" }], full, { ...deps, journal }),
    ).rejects.toThrow(/checkpoint/);
    expect(dispatched).toEqual([]);
  });

  it("leaves objective completion unverified when no checker is configured", async () => {
    results.push({ ok: true, summary: "Opened Clock." });
    replies.push(
      { text: "", toolCalls: [call("x", "open_application", { name: "Clock" })] },
      { text: "Alarm saved.", toolCalls: [] },
    );
    const out = await runTurn([{ role: "user", content: "Set an alarm for seven" }], full, {
      config: {},
    } as unknown as DispatchDeps);
    expect(out.status).toBe("unverified");
    expect(out.reply).not.toContain("Alarm saved.");
  });

  it("sends an identical message only once, even with reordered arguments and different call IDs", async () => {
    const journal = new WorkflowJournal();
    results.push({ ok: true, summary: "Message sent." });
    replies.push(
      {
        text: "",
        toolCalls: [
          call("a", "send_message", { to: "Mom", text: "hi" }),
          call("b", "send_message", { app: "whatsapp", text: "hi", to: " Mom " }),
        ],
      },
      answer,
    );
    const out = await runTurn([{ role: "user", content: "Message Mom hi" }], full, {
      ...deps,
      journal,
    });
    expect(dispatched).toEqual(["message"]);
    expect(out.toolResults).toHaveLength(1);
    const saved = journal.list()[0]!;
    expect(saved.operations).toHaveLength(1);
    expect(saved.operations![0]!.resultId).toBe(saved.results[0]!.result_id);
    expect(operationIds[0]).toBe(saved.operations![0]!.id);
    expect(saved.operations![0]!.key).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(saved.operations)).not.toContain("Mom");
    expect(seen[1]!.join(" ")).toContain("no additional action ran");
  });

  it("blocks a repeated alarm across rounds and an intervening read", async () => {
    replies.push(
      { text: "", toolCalls: [call("a", "set_alarm", { hour: 7, minute: 0 })] },
      {
        text: "",
        toolCalls: [call("b", "get_time", {}), call("c", "set_alarm", { minute: 0, hour: 7 })],
      },
      answer,
    );
    // Compound, so the first verified alarm doesn't end the turn on its receipt.
    await ask("Set an alarm at seven and then check the time");
    expect(dispatched).toEqual(["clock", "time"]);
  });

  // An accepted Clock intent: Android can't read alarms back, so it is never confirmed.
  const clockIntent = (summary: string): ToolResult => ({
    ok: true,
    summary,
    verification: {
      status: "unverified",
      method: "android_clock_intent_accepted",
      expected: { hour: 7, minute: 0 },
    },
  });

  it("runs the rest of a chain after an alarm Clock can't confirm, and says where it stands", async () => {
    results.push(clockIntent("Sent the 07:00 alarm request to your Clock app."), {
      ok: true,
      summary: "Do Not Disturb on.",
    });
    replies.push(
      { text: "", toolCalls: [call("a", "set_alarm", { hour: 7, minute: 0 })] },
      { text: "", toolCalls: [call("b", "device_control", { action: "dnd_on" })] },
      { text: "Alarm set for 7 and Do Not Disturb is on.", toolCalls: [] },
    );
    const out = await ask("set an alarm for 7am and turn on do not disturb");
    expect(dispatched).toEqual(["clock", "device"]);
    // Not "couldn't finish", and the alarm isn't called failed: it ran, unconfirmed.
    expect(out.reply).toBe(
      "Here's where that stands, sir: Not confirmed: Sent the 07:00 alarm request to your Clock app. Do Not Disturb on.",
    );
  });

  it("gives the model a result's note but never quotes it in a composed reply", async () => {
    results.push(
      {
        ok: false,
        error: "permission_required",
        summary: "JARVIS needs Notification access for that.",
        note: "Call request_tool_access for this tool first, then try it again.",
      },
      { ok: true, summary: "Do Not Disturb on." },
    );
    replies.push(
      { text: "", toolCalls: [call("a", "read_notifications", {})] },
      { text: "", toolCalls: [call("b", "device_control", { action: "dnd_on" })] },
      { text: "Read your notifications and turned on Do Not Disturb.", toolCalls: [] },
    );
    const out = await runTurn(
      [{ role: "user", content: "read my notifications and turn on do not disturb" }],
      full,
      {
        ...deps,
        verifyCompletion: async () => ({
          status: "partial" as const,
          completed: ["Do Not Disturb on"],
          remaining: [],
        }),
      },
    );
    // The model read it beside the result…
    expect(seen[1].at(-1)).toContain("request_tool_access");
    // …and the user hears only the summary (device run 2026-12-17).
    expect(out.reply).toContain("JARVIS needs Notification access for that.");
    expect(out.reply).not.toContain("request_tool_access");
  });

  it("still refuses a repeat of that alarm, through a phone task or with a label", async () => {
    results.push(clockIntent("Sent the 07:00 alarm request to your Clock app."));
    replies.push(
      { text: "", toolCalls: [call("a", "set_alarm", { hour: 7, minute: 0 })] },
      {
        text: "",
        toolCalls: [
          call("b", "phone_task", { goal: "open Clock, set a 7am alarm", consequence: "change" }),
        ],
      },
      { text: "", toolCalls: [call("c", "set_alarm", { hour: 7, minute: 0, label: "flight" })] },
      answer,
    );
    // Not a request that names the alarm: that one ends on the alarm's own receipt.
    const out = await ask("I have a flight, don't let me sleep past 7");
    expect(dispatched).toEqual(["clock"]);
    expect(seen[2]!.join(" ")).toContain("could repeat it");
    expect(seen[3]!.join(" ")).toContain("could repeat it");
    // The refused repeats weren't steps of the request.
    expect(out.reply).toBe("Sent the 07:00 alarm request to your Clock app.");
  });

  it("runs no other change after a phone task with an unknown outcome, and says so", async () => {
    results.push({ ok: false, summary: "Lost the phone task mid-way.", error: "operator_lost" });
    replies.push(
      {
        text: "",
        toolCalls: [
          call("a", "phone_task", { goal: "order my usual on Swiggy", consequence: "external" }),
        ],
      },
      { text: "", toolCalls: [call("b", "device_control", { action: "dnd_on" })] },
      { text: "Ordered, and Do Not Disturb is on.", toolCalls: [] },
    );
    const out = await ask("order my usual on Swiggy and turn on do not disturb");
    expect(dispatched).toEqual(["phone_task"]);
    expect(out.reply).toBe("Lost the phone task mid-way. The rest of that request didn't run.");
  });

  it("doesn't end a chain on the receipt of its first step", async () => {
    results.push(
      { ok: true, summary: "Flashlight on." },
      { ok: true, summary: "Do Not Disturb on." },
    );
    replies.push(
      { text: "", toolCalls: [call("a", "device_control", { action: "flashlight_on" })] },
      { text: "", toolCalls: [call("b", "device_control", { action: "dnd_on" })] },
      { text: "Torch and Do Not Disturb are on.", toolCalls: [] },
    );
    const out = await ask("turn on the torch and do not disturb");
    expect(dispatched).toEqual(["device", "device"]);
    expect(out.reply).toBe("Torch and Do Not Disturb are on.");
  });

  it("does not retry an effect with an unknown outcome, but permits a fresh user request", async () => {
    results.push({ ok: false, summary: "Native response lost.", error: "plugin_error" });
    const timer = call("a", "set_timer", { seconds: 60 });
    replies.push(
      { text: "", toolCalls: [timer] },
      { text: "", toolCalls: [{ ...timer, id: "b" }] },
      answer,
    );
    await ask("Start a one minute timer");
    expect(dispatched).toEqual(["clock"]);
    expect(seen[2]!.join(" ")).toContain("may already have taken effect");
    replies.push({ text: "", toolCalls: [timer] }, answer);
    await ask("I checked. Start a new one minute timer");
    expect(dispatched).toEqual(["clock", "clock"]);
    expect(operationIds[0]).not.toBe(operationIds[1]);
  });

  it("allows fresh reads and restoring an absolute state after another mutation", async () => {
    replies.push(
      {
        text: "",
        toolCalls: [
          call("a", "set_volume", { level: 20 }),
          call("b", "get_time", {}),
          call("c", "set_volume", { level: 30 }),
          call("d", "get_time", {}),
          call("e", "set_volume", { level: 20 }),
        ],
      },
      answer,
    );
    await ask("Change the volume and restore it");
    expect(dispatched).toEqual(["set_volume", "time", "set_volume", "time", "set_volume"]);
    expect(new Set(operationIds.filter(Boolean)).size).toBe(3);
  });

  it("cannot retry an unconfirmed alarm through phone_task, but can still read", async () => {
    results.push({
      ok: true,
      summary: "Alarm request sent; check Clock.",
      verification: {
        status: "unverified",
        method: "android_clock_intent_accepted",
        expected: { hour: 7, minute: 0 },
      },
    });
    replies.push(
      { text: "", toolCalls: [call("a", "set_alarm", { hour: 7, minute: 0 })] },
      {
        text: "",
        toolCalls: [
          call("b", "phone_task", { goal: "Set the seven o'clock alarm", consequence: "change" }),
          call("c", "get_time", {}),
        ],
      },
      { text: "Please check Clock.", toolCalls: [] },
    );
    const out = await ask("Get me up at seven");
    expect(dispatched).toEqual(["clock", "time"]);
    expect(seen[2]!.join(" ")).toContain("Do not retry it through another tool");
    expect(out.status).toBe("unverified");
  });

  it("rejects malformed or injected calls before any dispatch and lets the model correct them", async () => {
    replies.push(
      {
        text: "",
        toolCalls: [
          call("x", "made_up", { type: "message", to: "Mom", text: "hi" }),
          call("y", "set_timer", { seconds: "60" }),
          { ...call("z", "get_time", {}), argumentError: "Invalid JSON" },
        ],
      },
      { text: "", toolCalls: [call("valid", "set_timer", { seconds: 60 })] },
      answer,
    );
    await ask("Start a one minute timer");
    expect(dispatched).toEqual(["clock"]);
    expect(seen[1]!.filter((s) => s.includes("Not run:")).length).toBe(3);
  });

  it("cannot report success when every requested call was invalid", async () => {
    replies.push(
      { text: "", toolCalls: [call("x", "set_alarm", { hour: 25, minute: 0 })] },
      answer,
    );
    const out = await ask("Set an alarm");
    expect(dispatched).toEqual([]);
    expect(out.status).toBe("unverified");
    expect(out.reply).toContain("Not run:");
  });

  it("keeps an honest answer after a refused call, but never a claim", async () => {
    // Probe 2026-12-03: a model that called a tool it doesn't have, then said so plainly,
    // was replaced by "Not run: Unknown or unavailable tool. Correct the call using…".
    const honest = "I can't order food myself, but I can open Swiggy for you.";
    replies.push(
      { text: "", toolCalls: [call("x", "order_food", { item: "pizza" })] },
      { text: "", toolCalls: [call("r", "reply", { text: honest, done: false })] },
    );
    expect((await ask("order a pizza")).reply).toBe(honest);
    expect(dispatched).toEqual([]);

    // Labelled "not done", but the words say it was: the refusal stands.
    replies.push(
      { text: "", toolCalls: [call("x", "order_food", { item: "pizza" })] },
      { text: "", toolCalls: [call("r", "reply", { text: "Your order is placed.", done: false })] },
    );
    expect((await ask("order a pizza")).reply).toContain("Not run:");
  });

  it("reviews a simple wrong-tool success against the actual objective", async () => {
    results.push({ ok: true, summary: "Opened Clock." });
    replies.push(
      { text: "", toolCalls: [call("x", "open_application", { name: "Clock" })] },
      { text: "Alarm set for seven.", toolCalls: [] },
    );
    const verifyCompletion = vi.fn(async () => ({
      status: "partial" as const,
      completed: ["Opened Clock"],
      remaining: ["Create a seven o'clock alarm"],
    }));
    const out = await runTurn([{ role: "user", content: "Set an alarm for seven" }], full, {
      ...deps,
      verifyCompletion,
    });
    expect(verifyCompletion).toHaveBeenCalledOnce();
    expect(out.status).toBe("partial");
    expect(out.reply).toContain("Still unconfirmed");
    expect(out.reply).not.toContain("Alarm set for seven");
  });
});

describe("runTurn — a phone task that acted and failed is not re-run", () => {
  const task = (id: string, goal: string) => ({
    text: "",
    toolCalls: [{ id, name: "phone_task", args: { goal, consequence: "change" } }],
  });
  const stopped = (acted: boolean): ToolResult => ({
    ok: false,
    summary: "Nothing on screen is changing, sir — I've stopped.",
    error: "incomplete",
    data: { findings: [], verificationReceipt: "", acted },
  });

  it("refuses a reworded retry in the same turn", async () => {
    // Live 2026-10-19: 4 shutter taps, ok=false, then a reworded task took 4 more photos.
    results.push(stopped(true));
    replies.push(
      task("c1", "click a photo"),
      task("c2", "open the Camera app and press the shutter button once"),
      {
        text: "I tapped the shutter but couldn't confirm a photo was saved — please check.",
        toolCalls: [],
      },
    );
    const out = await ask("click a photo");
    expect(dispatched).toEqual(["phone_task"]);
    expect(out.toolResults).toHaveLength(1);
    expect(seen[2]!.at(-1)).toMatch(/^\{"ok":false,"summary":"Not run\./);
    expect(out.reply).toBe(stopped(true).summary);
  });

  it("still retries one that failed before touching anything", async () => {
    results.push(stopped(false));
    replies.push(task("c1", "click a photo"), task("c2", "open Camera, take a photo"), {
      text: "Done.",
      toolCalls: [],
    });
    await ask("click a photo");
    expect(dispatched).toEqual(["phone_task", "phone_task"]);
  });
});

describe("runTurn — a successful whole phone task is not handed off again", () => {
  const task = (id: string, goal: string) => ({
    text: "",
    toolCalls: [{ id, name: "phone_task", args: { goal, consequence: "change" } }],
  });

  it("retains the first receipt and refuses a reworded lookup in a later round", async () => {
    results.push({
      ok: true,
      summary: "IMEI 1: 111111111111111; IMEI 2: 222222222222222.",
      data: { verificationReceipt: `aura.verify.v1:model:${"a".repeat(64)}` },
    });
    replies.push(
      task("first", "Find the IMEI in Settings"),
      task("second", "Open About phone and read the IMEI number"),
      { text: "The saved result contains the answer.", toolCalls: [] },
    );
    const out = await ask("Check my phone's IMEI number");
    expect(dispatched).toEqual(["phone_task"]);
    expect(out.toolResults).toHaveLength(1);
    expect(seen[2]!.at(-1)).toContain(
      "Not run: one phone task per request, and one already completed",
    );
    expect(seen[2]!.at(-1)).toContain(
      "Existing result: IMEI 1: 111111111111111; IMEI 2: 222222222222222.",
    );
  });

  it("also refuses a second handoff in the same batch, but allows a fresh request", async () => {
    const first = task("first", "Find the IMEI");
    replies.push(
      {
        text: "",
        toolCalls: [
          ...first.toolCalls,
          ...task("second", "Read the IMEI in About phone").toolCalls,
        ],
      },
      { text: "Here is the answer.", toolCalls: [] },
    );
    await ask("Check my IMEI");
    expect(dispatched).toEqual(["phone_task"]);
    replies.push(task("fresh", "Read my Android version"), { text: "Android 16.", toolCalls: [] });
    await ask("Now check my Android version");
    expect(dispatched).toEqual(["phone_task", "phone_task"]);
  });
});

describe("runTurn — STOP", () => {
  it("does not dispatch a model reply that arrived after STOP and does not cancel the next turn", async () => {
    const journal = new WorkflowJournal();
    const call = { text: "", toolCalls: [{ id: "one", name: "set_timer", args: { seconds: 1 } }] };
    replies.push(call);
    onReply = () => {
      const current = journal.list().find((run) => run.state === "running");
      expect(current).toBeDefined();
      journal.requestStop(current!.id);
    };
    await runTurn([{ role: "user", content: "First timer" }], full, { ...deps, journal });
    expect(dispatched).toEqual([]);
    onReply = undefined;
    replies.push(call, { text: "Timer set", toolCalls: [] });
    await runTurn([{ role: "user", content: "Next timer" }], full, { ...deps, journal });
    expect(dispatched).toEqual(["clock"]);
  });
  it("prevents later tools in the same response after STOP", async () => {
    replies.push({
      text: "",
      toolCalls: [
        { id: "one", name: "set_timer", args: { seconds: 1 } },
        { id: "two", name: "set_alarm", args: { hour: 8, minute: 0 } },
      ],
    });
    await runTurn([{ role: "user", content: "Timer and alarm" }], full, {
      ...deps,
      shouldStopPhoneTask: () => dispatched.length > 0,
    });
    expect(dispatched).toEqual(["clock"]);
  });
  it("ends the turn on the task's own words, with no model round to recast it", async () => {
    // Live 2026-10-20: STOP mid TV task, then "I wasn't able to complete that task on
    // your TV. Would you like me to try again…?"
    results.push({ ok: false, summary: "Stopped.", error: "cancelled" });
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "c1", name: "tv_control", args: { action: "task", target: "play rain" } },
        ],
      },
      { text: "I wasn't able to complete that task on your TV.", toolCalls: [] },
    );
    const out = await ask("On YouTube on the TV, search for rain sounds and play the third result");
    expect(out.reply).toBe("Stopped.");
    expect(seen).toHaveLength(1);
  });
});

describe("forced function calls (act or reply)", () => {
  it("forces a call every round and reads a lone reply as the answer", async () => {
    replies.push({ text: "", toolCalls: [{ id: "r", name: "reply", args: { text: "Tokyo." } }] });
    const out = await ask("what is the capital of Japan");
    expect(seenForce).toEqual([true]);
    expect(seenTools[0]).toContain("reply");
    expect(dispatched).toEqual([]);
    expect(out.reply).toBe("Tokyo.");
  });

  it("takes words back from a forced call (Groq's tool_use_failed text) in that one call", async () => {
    replies.push({ text: "Tokyo is the capital of Japan.", toolCalls: [] });
    const out = await ask("what is the capital of Japan");
    expect(seenForce).toEqual([true]);
    expect(out.reply).toBe("Tokyo is the capital of Japan.");
  });

  it("never shows a reply written alongside an action; the receipt answers", async () => {
    results.push({ ok: true, summary: "Flashlight off.", status: "succeeded" } as ToolResult);
    replies.push({
      text: "",
      toolCalls: [
        { id: "r", name: "reply", args: { text: "Done, the torch is off." } },
        { id: "d", name: "device_control", args: { action: "flashlight_off" } },
      ],
    });
    const out = await ask("turn the torch off please, it's too bright");
    expect(dispatched).toEqual(["device"]);
    expect(out.reply).toBe("Flashlight off.");
  });

  it("answers the early reply too, so every call has its response", async () => {
    results.push({ ok: true, summary: "Timer started." });
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "t", name: "set_timer", args: { seconds: 300 } },
          { id: "r", name: "reply", args: { text: "Started!" } },
        ],
      },
      { text: "", toolCalls: [{ id: "r2", name: "reply", args: { text: "Timer's running." } }] },
    );
    const out = await ask("Set a timer for five minutes and then turn on do not disturb");
    expect(seen[1]!.slice(-2)).toEqual([
      expect.stringContaining("Timer started."),
      expect.stringContaining("Not shown to the user"),
    ]);
    expect(out.reply).not.toContain("Started!");
  });

  it("asks once more unforced when every model answered the forced call badly", async () => {
    const { ExhaustedError } = await import("./ask");
    const malformed = new ProviderError("Gemini returned no answer", { status: 400 });
    ladderError = new ExhaustedError("I've used up the free quota.", malformed);
    replies.push({ text: "Hello.", toolCalls: [] });
    const out = await ask("hi there");
    expect(seenForce).toEqual([true, undefined]);
    expect(out.reply).toBe("Hello.");
  });

  // A lone `reply` with no text (missing, unreadable or empty) used to save and show an
  // empty answer.
  const blank = (args: Record<string, unknown> = {}, argumentError?: string): LLMReply => ({
    text: "",
    toolCalls: [{ id: "r", name: "reply", args, ...(argumentError ? { argumentError } : {}) }],
  });

  it("asks once more, silently, when a reply came with no text", async () => {
    for (const empty of [
      blank(),
      blank({ text: "  ", done: false }),
      blank({ text: { en: "Tokyo" } }),
      blank({}, "Arguments must be a valid JSON object."),
    ]) {
      seen.length = 0;
      replies.push(empty, {
        text: "",
        toolCalls: [{ id: "r", name: "reply", args: { text: "Tokyo." } }],
      });
      const out = await ask("what is the capital of Japan");
      expect(out.reply).toBe("Tokyo.");
      expect(seen).toHaveLength(2);
      // The note goes alone: an empty assistant message is a 400 on some providers.
      expect(seen[1]).toHaveLength(2);
      expect(seen[1]![1]).toMatch(/^\(Automatic check, not from the user\.\)/);
    }
  });

  it("says it has no answer when the second try is blank too: no blank, no claim, no third try", async () => {
    replies.push(blank({ done: true }), blank());
    const out = await ask("set an alarm for 7");
    expect(seen).toHaveLength(2);
    expect(dispatched).toEqual([]);
    expect(out.reply).toBe(
      "I couldn't put an answer together just now, so nothing new was done. Please ask me again.",
    );
    expect(out.status).not.toBe("succeeded");
  });

  it("gives a one-round turn that answered blank its one more try, then says so", async () => {
    replies.push(blank(), blank());
    const out = await runTurn([{ role: "user", content: "what is the capital of Japan" }], full, {
      ...deps,
      maxToolRounds: 1,
    });
    expect(seen).toHaveLength(2);
    expect(out.reply).toMatch(/^I couldn't put an answer together/);
  });

  it("answers from the tools' own results when the reply after them is blank, running nothing again", async () => {
    results.push({ ok: true, summary: "Timer set for 5 minutes." });
    replies.push(
      { text: "", toolCalls: [{ id: "t", name: "set_timer", args: { seconds: 300 } }] },
      blank({ done: true }),
    );
    const out = await ask("Set a timer for five minutes and then tell me how long it has left");
    expect(dispatched).toEqual(["clock"]);
    expect(seen).toHaveLength(2);
    expect(out.reply).toContain("Timer set for 5 minutes.");
  });

  it("doesn't retry a ladder whose key was refused with a 400", async () => {
    const { ExhaustedError } = await import("./ask");
    const expired = new ProviderError("Gemini 400", {
      status: 400,
      detail: '{"error":{"code":400,"message":"API key expired. Please renew the API key."}}',
    });
    ladderError = new ExhaustedError("My API key was refused.", expired);
    await expect(ask("hi there")).rejects.toThrow("refused");
    expect(seenForce).toEqual([true]);
  });

  it("doesn't retry a ladder that ran out of quota", async () => {
    const { ExhaustedError } = await import("./ask");
    const limited = new ProviderError("rate limited", { status: 429 });
    ladderError = new ExhaustedError("I've used up the free quota.", limited);
    await expect(ask("hi there")).rejects.toThrow("free quota");
    expect(seenForce).toEqual([true]);
  });
});

describe("workflow handover and completion", () => {
  it.each([
    { ok: true, summary: "Timer started.", status: "succeeded" },
    { ok: false, summary: "Permission denied.", error: "approval_denied", status: "blocked" },
    { ok: false, summary: "Timer could not be started.", status: "failed" },
  ])(
    "ends a single one-step action on its own receipt, with no review ($status)",
    async (receipt) => {
      results.push(receipt);
      replies.push(
        { text: "", toolCalls: [{ id: "t", name: "set_timer", args: { seconds: 300 } }] },
        { text: "Timer started.", toolCalls: [] },
      );
      const verifyCompletion = vi.fn(async () => ({
        status: "succeeded" as const,
        completed: ["Timer requested"],
        remaining: [],
      }));
      const out = await runTurn([{ role: "user", content: "Set a timer for five minutes" }], full, {
        ...deps,
        verifyCompletion,
      });
      // Verified success: the receipt is the answer (one model call). Failures were never reviewed.
      expect(verifyCompletion).not.toHaveBeenCalled();
      expect(seen).toHaveLength(receipt.ok ? 1 : 2);
      expect(out.status).toBe(receipt.status);
      expect(out.reply).toBe(receipt.summary);
    },
  );

  it("does not ask again for a declined message with different words in the same turn", async () => {
    const deny = "You declined the message.";
    results.push({ ok: false, summary: deny, error: "approval_denied" });
    for (const text of ["see you soon", "blue kite"]) {
      replies.push({
        text: "",
        toolCalls: [{ id: text, name: "send_message", args: { to: "Priya", text } }],
      });
    }
    const out = await ask("Message Priya saying see you soon");
    expect(dispatched).toEqual(["message"]);
    expect(out.reply).toBe(deny);
  });

  it("sends a message the model understood, in one model call, words untouched", async () => {
    // No grammar for "message X saying Y": the model reads the request, the tool sends.
    const sent: unknown[] = [];
    dispatchHook = async (spec) => {
      sent.push(spec);
      return { ok: true, summary: "Message sent to Mom on WhatsApp." };
    };
    const text = "I'm not coming home tonight, don't wait up";
    replies.push({
      text: "",
      toolCalls: [{ id: "m", name: "send_message", args: { to: "Mom", text } }],
    });
    const verifyCompletion = vi.fn();
    const out = await runTurn([{ role: "user", content: `Text mom saying ${text}` }], full, {
      ...deps,
      verifyCompletion,
    });
    expect(sent).toEqual([{ type: "message", to: "Mom", text, app: "whatsapp" }]);
    expect(seen).toHaveLength(1);
    expect(verifyCompletion).not.toHaveBeenCalled();
    expect(out.reply).toBe("Message sent to Mom on WhatsApp.");
  });

  it("reviews a single action the request didn't name (live: asked DND, torch went off)", async () => {
    results.push({ ok: true, summary: "Flashlight off." });
    replies.push(
      {
        text: "",
        toolCalls: [{ id: "d", name: "device_control", args: { action: "flashlight_off" } }],
      },
      { text: "Done.", toolCalls: [] },
    );
    const verifyCompletion = vi.fn(async () => ({
      status: "partial" as const,
      completed: ["Flashlight off."],
      remaining: ["turn do not disturb off"],
    }));
    const out = await runTurn(
      [{ role: "user", content: "please turn do not disturb off again" }],
      full,
      {
        ...deps,
        verifyCompletion,
      },
    );
    expect(verifyCompletion).toHaveBeenCalledOnce();
    expect(out.status).toBe("partial");
    expect(out.reply).toContain("Still unconfirmed: turn do not disturb off");
  });

  it("never ends on an earlier round's receipt when this round's call was rejected", async () => {
    results.push({ ok: true, summary: "Flashlight off.", status: "succeeded" } as ToolResult);
    replies.push(
      {
        text: "",
        toolCalls: [{ id: "a", name: "device_control", args: { action: "flashlight_off" } }],
      },
      // Rejected (unknown action), so nothing reaches toolResults this round.
      {
        text: "",
        toolCalls: [{ id: "b", name: "device_control", args: { action: "dnd_off", bogus: 1 } }],
      },
      { text: "Done.", toolCalls: [] },
    );
    const verifyCompletion = vi.fn(async () => ({
      status: "partial" as const,
      completed: ["Flashlight off."],
      remaining: ["turn do not disturb off"],
    }));
    const out = await runTurn(
      [{ role: "user", content: "please turn do not disturb off again" }],
      full,
      {
        ...deps,
        verifyCompletion,
      },
    );
    expect(dispatched).toEqual(["device"]);
    expect(verifyCompletion).toHaveBeenCalledOnce();
    expect(out.reply).not.toBe("Flashlight off.");
  });

  it("still reviews a compound request that one action only partly covered", async () => {
    results.push({ ok: true, summary: "Timer started." });
    replies.push(
      { text: "", toolCalls: [{ id: "t", name: "set_timer", args: { seconds: 300 } }] },
      { text: "Timer started and Do Not Disturb is on.", toolCalls: [] },
    );
    const verifyCompletion = vi.fn(async () => ({
      status: "partial" as const,
      completed: ["Timer started"],
      remaining: ["Turn on Do Not Disturb"],
    }));
    const out = await runTurn(
      [{ role: "user", content: "Set a timer for five minutes and then turn on do not disturb" }],
      full,
      { ...deps, verifyCompletion },
    );
    expect(verifyCompletion).toHaveBeenCalledOnce();
    expect(out.status).toBe("partial");
    expect(out.reply).toContain("Still unconfirmed");
  });

  it("reviews a multi-tool turn even when the wording looked simple", async () => {
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "a", name: "get_time", args: {} },
          { id: "b", name: "get_day", args: {} },
        ],
      },
      { text: "Saturday at four.", toolCalls: [] },
    );
    const verifyCompletion = vi.fn(async () => ({
      status: "succeeded" as const,
      completed: ["Time and date read"],
      remaining: [],
    }));
    await runTurn([{ role: "user", content: "What time is it?" }], full, {
      ...deps,
      verifyCompletion,
    });
    expect(verifyCompletion).toHaveBeenCalledOnce();
  });
  it("retains a researched answer when checking is unavailable instead of dumping raw pages", async () => {
    const answer =
      "Service A observes UI; Service B observes notifications. Sources: https://example.test/a and https://example.test/b";
    results.push({ ok: true, summary: "Raw page text ".repeat(1000) });
    replies.push(
      {
        text: "",
        toolCalls: [{ id: "r", name: "read_webpage", args: { url: "https://example.test/a" } }],
      },
      { text: answer, toolCalls: [] },
    );
    const verifyCompletion = vi.fn(async () => ({
      status: "unverified" as const,
      completed: [],
      remaining: ["Citation check unavailable"],
    }));
    const out = await runTurn(
      [{ role: "user", content: "Compare the services and cite sources" }],
      full,
      { ...deps, verifyCompletion },
    );
    expect(verifyCompletion).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      answer,
      expect.any(Function),
    );
    expect(out.reply).toContain(answer);
    expect(out.reply).not.toContain("Raw page text");
    expect(out.status).toBe("unverified");
  });
  it("delivers full PC findings and artifacts to the next model", async () => {
    results.push({
      ok: true,
      summary: "Comparison ready",
      data: {
        findings: ["x".repeat(3000), "Laptop B: ₹42,100 — https://vendor.example/B"],
        artifacts: [{ uri: "D:/Reports/comparison.txt", kind: "document" }],
        proof: { passed: true, evidence_ids: ["comparison-read"] },
      },
    });
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "pc-1", name: "pc_task", args: { goal: "Compare laptops", kind: "browser" } },
        ],
      },
      { text: "Laptop B costs ₹42,100.", toolCalls: [] },
    );
    await ask("Compare laptops on my PC");
    const payload = seen[1]!
      .map((s) => {
        try {
          return JSON.parse(s);
        } catch {
          return null;
        }
      })
      .find((r) => r?.version === 1);
    expect(payload.findings.at(-1)).toContain("₹42,100");
    expect(payload.artifacts[0].uri).toBe("D:/Reports/comparison.txt");
  });

  it("replaces a saved-file claim when only opening the app was proved", async () => {
    const journal = new WorkflowJournal();
    const verifyCompletion = vi.fn(async () => ({
      status: "partial" as const,
      completed: ["Opened Notepad"],
      remaining: ["Save the comparison"],
    }));
    results.push({ ok: true, summary: "Opened Notepad" });
    replies.push(
      {
        text: "",
        toolCalls: [{ id: "open-1", name: "open_application", args: { name: "Notepad" } }],
      },
      { text: "Saved your comparison.", toolCalls: [] },
    );
    const output = await runTurn(
      [{ role: "user", content: "Open Notepad and save the comparison" }],
      full,
      { ...deps, journal, verifyCompletion },
    );
    expect(output.reply).toContain("Still unconfirmed: Save the comparison");
    expect(output.reply).not.toContain("Saved your comparison");
    expect(journal.listSuspended()[0]?.completion?.status).toBe("partial");
  });
});

describe("runTurn — said it did it but didn't", () => {
  it("checks Done against the unstarted phone request and refuses a live-read claim without a tool", async () => {
    const objective = "Open Settings and freshly read both IMEI numbers from the phone screen";
    const journal = new WorkflowJournal();
    replies.push(
      {
        text: "Access is confirmed. Here are both IMEI numbers read live from the screen.",
        toolCalls: [],
      },
      {
        text: "",
        toolCalls: [
          { id: "fresh-imei", name: "phone_task", args: { goal: objective, consequence: "look" } },
        ],
      },
      { text: "Here is the verified phone result.", toolCalls: [] },
    );
    const out = await runTurn(
      [
        { role: "user", content: objective },
        {
          role: "assistant",
          content:
            "Not run. Call request_tool_access, then enable JARVIS in Accessibility settings.",
        },
        { role: "user", content: "Done" },
      ],
      full,
      { ...deps, journal },
    );
    expect(dispatched).toEqual(["phone_task"]);
    expect(seen[1].at(-1)).toContain("called no tool");
    expect(out.reply).not.toContain("Access is confirmed");
    expect(journal.list()[0].objective).toBe(objective);
    expect(journal.list()[0].state).toBe("succeeded");
  });

  it("keeps an acknowledgment of completed work from forcing another phone read", async () => {
    replies.push({ text: "You're welcome.", toolCalls: [] });
    const out = await runTurn(
      [
        { role: "user", content: "Read my IMEI" },
        { role: "assistant", content: "Both IMEI numbers were read and reported." },
        { role: "user", content: "Done" },
      ],
      full,
      deps,
    );
    expect(dispatched).toEqual([]);
    expect(out.reply).toBe("You're welcome.");
  });

  it("renders requested content without an action, but still guards sending or saving it", async () => {
    const request = "Show a bar chart and table, a flowchart and a two-item schedule";
    const answer = 'Here you go: [CHART type="bar"]{"labels":["Apples"],"values":[3]}[/CHART]';
    expect(claimedWithoutActing(request, answer, false)).toBe(false);
    expect(claimedWithoutActing("Make a chart and email it", "Sent it.", false)).toBe(true);
    expect(claimedWithoutActing("Make a chart and email it", "Done.", false)).toBe(true);
    expect(claimedWithoutActing("Create a table and save it", "I've saved it.", false)).toBe(true);
    replies.push({ text: answer, toolCalls: [] });
    expect((await ask(request)).reply).toBe(answer);
    expect(dispatched).toEqual([]);
  });
  it("rechecks a claimed action that made no tool call, and never speaks the claim", async () => {
    // Live 2026-09-23: the model copied an earlier turn instead of calling phone_task.
    replies.push(
      { text: "I've opened Android's Accessibility settings.", toolCalls: [] },
      {
        text: "",
        toolCalls: [
          { id: "c1", name: "phone_task", args: { goal: "find storage", consequence: "look" } },
        ],
      },
      { text: "55.2 GB is used.", toolCalls: [] },
    );
    const out = await ask("On my phone, open Settings and find how much storage is used");
    expect(dispatched).toEqual(["phone_task"]);
    expect(out.reply).toBe("55.2 GB is used.");
    expect(seen[1]!.at(-1)).toMatch(/called no tool/);
  });

  it("rechecks a reply that copies an earlier failure instead of trying", async () => {
    // Live 2026-11-29: the torch had just come on; "switch off" got the old failure text.
    results.push({ ok: true, summary: "Flashlight off.", status: "succeeded" } as ToolResult);
    replies.push(
      {
        text: "I couldn't finish all of that, sir. Flashlight on. Still unconfirmed: switch off the torch",
        toolCalls: [],
      },
      {
        text: "",
        toolCalls: [{ id: "f", name: "device_control", args: { action: "flashlight_off" } }],
      },
    );
    // History as conversation.ts replays it: the earlier "Flashlight on." came from a call.
    const history: ChatMessage[] = [
      { role: "user", content: "please switch on the torch for me" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "h0", name: "device_control", args: { action: "flashlight_on" } }],
      },
      {
        role: "tool",
        toolCallId: "h0",
        toolName: "device_control",
        content: JSON.stringify({ ok: true, summary: "Flashlight on." }),
      },
      { role: "assistant", content: "Flashlight on." },
    ];
    const out = await runTurn(
      [...history, { role: "user", content: "please switch off the torch for me" }],
      full,
      deps,
    );
    expect(dispatched).toEqual(["device"]);
    expect(seen[1]!.at(-1)).toMatch(/nothing was tried/);
    // The recheck round made no call, so the one action still ends the turn on its receipt.
    expect(seen).toHaveLength(2);
    expect(out.reply).toBe("Flashlight off.");
  });

  describe("a file said to be sent (trace 2026-12-14, prompt 1)", () => {
    const request = "Make a document about fighter jets and send that file to Dad on WhatsApp";
    const send = (args: Record<string, unknown>) => ({
      text: "",
      toolCalls: [{ id: "s", name: "send_message", args: { to: "Dad", ...args } }],
    });

    it("refuses a text summary sent in place of the file, and tells the model how", async () => {
      replies.push(send({ text: "Fighter jets: a summary" }), {
        text: "I couldn't send the document, sir.",
        toolCalls: [],
      });
      const out = await ask(request);
      // No card: words never stand in for a file the user asked for (device run 2026-12-17).
      expect(dispatched).toEqual([]);
      expect(seen.at(-1)!.at(-1)).toMatch(/make_artifact/);
      expect(out.reply).toMatch(/attach a page, document or code I made, or photos/);
      expect(out.reply).not.toMatch(/make_artifact/);
    });

    it("rechecks a text summary called sending the file", async () => {
      results.push({
        ok: true,
        summary: "Sent to Dad on WhatsApp.",
        status: "succeeded",
      } as ToolResult);
      replies.push(
        send({ text: "Fighter jets: a summary" }),
        { text: "I've sent the document to Dad on WhatsApp.", toolCalls: [] },
        { text: "I texted Dad a summary; the document itself wasn't attached.", toolCalls: [] },
      );
      // "send it", not "send that file": words alone may be what was asked.
      const out = await ask("Make a document about fighter jets and send it to Dad on WhatsApp");
      expect(seen.at(-1)!.at(-1)).toMatch(/no file was\s+attached/);
      expect(out.reply).toBe("I texted Dad a summary; the document itself wasn't attached.");
    });

    it("keeps the manual Send visible despite Ready and a passing review", async () => {
      results.push(
        { ok: true, summary: "Made the page." },
        { ok: true, summary: "Page attached. Tap Send.", data: { attached: "a.html", sent: false } },
      );
      replies.push(
        { text: "", toolCalls: [{ id: "m", name: "make_artifact", args: {
          kind: "page", title: "Jets", request: "Make a page about jets",
        } }] },
        send({ file: "Jets" }),
        { text: "Ready.", toolCalls: [] },
      );
      const out = await ask(request);
      expect(out.reply).toContain("Page attached. Tap Send.");
      expect(out.status).toBe("unverified");
    });

    const photos = (args: Record<string, unknown> = {}) => send({ pick_photos: true, ...args });
    const attachedPhotos = (): ToolResult => ({
      ok: true,
      summary: "I opened WhatsApp with 2 photos attached for Dad. It isn't sent yet: tap Send.",
      data: { attached: "2 photos", sent: false },
    });

    it("answers a plain attach with its receipt, in one model call", async () => {
      results.push(attachedPhotos());
      replies.push(photos());
      const out = await ask("send my photos to Dad on WhatsApp");
      expect(seen).toHaveLength(1);
      expect(out.reply).toBe(attachedPhotos().summary);
      expect(out.status).toBe("unverified");
    });

    it("sends the words after the photos, but attaches the photos once", async () => {
      results.push(attachedPhotos(), { ok: true, summary: "Sent to Dad on WhatsApp." });
      replies.push(photos(), photos(), send({ text: "on my way" }), { text: "Done.", toolCalls: [] });
      const out = await ask("send Dad the photos on WhatsApp and tell him I'm on my way");
      expect(dispatched).toEqual(["message", "message"]);
      expect(seen[2]!.at(-1)).toMatch(/Already attached once/);
      expect(out.reply).toContain(attachedPhotos().summary);
      // The attaching itself is proven: only the user's Send is left.
      expect(out.reply).not.toMatch(/not confirmed|failed/i);
      expect(out.status).toBe("unverified");
    });

    it("tells the model an attached file still waits on the user's Send", async () => {
      const attached =
        "I opened WhatsApp with Fighter-jets.html attached for Dad. It isn't sent yet: check it's Dad's chat and tap Send.";
      results.push({
        ok: true,
        summary: attached,
        status: "succeeded",
        data: { attached: "Fighter-jets.html", sent: false },
      } as ToolResult);
      replies.push(
        send({ file: "lq3x9a2b" }),
        { text: "Done, the HTML page has been sent to Dad.", toolCalls: [] },
        { text: "Done, the HTML page has been sent to Dad.", toolCalls: [] },
      );
      const out = await ask(request);
      expect(seen.at(-1)!.at(-1)).toMatch(/only attached/);
      // Said twice: the attach step's own words are the answer.
      expect(out.reply).toBe(attached);
    });

    it("says a made page and a failed send in two short sentences (phone test 2026-12-14)", async () => {
      results.push(
        {
          ok: true,
          summary:
            'Made the web page "Calculator" (artifact mxn7yd02uy17). It\'s in the chat as a card: tap it to open it.',
          status: "succeeded",
        } as ToolResult,
        {
          ok: false,
          summary: "I couldn't attach “Calculator”, so nothing was sent.",
          error: "file_unavailable",
        } as ToolResult,
      );
      replies.push(
        {
          text: "",
          toolCalls: [
            {
              id: "m",
              name: "make_artifact",
              args: { kind: "page", title: "Calculator", request: "a calculator in HTML" },
            },
          ],
        },
        send({ file: "Calculator" }),
        { text: "Done, sir.", toolCalls: [] },
      );
      const verifyCompletion = vi.fn(async () => ({
        status: "partial" as const,
        completed: ["Calculator page"],
        remaining: ["Send it to Papa on WhatsApp"],
      }));
      const out = await runTurn(
        [{ role: "user", content: "Make a calculator using html and send it to Papa on whatsapp" }],
        full,
        { ...deps, verifyCompletion },
      );
      expect(out.reply).toBe(
        "I couldn't finish all of that, sir. Made the web page \"Calculator\". Failed: I couldn't attach “Calculator”, so nothing was sent.",
      );
    });
  });

  it("checks only once", async () => {
    replies.push(
      { text: "I've opened it.", toolCalls: [] },
      { text: "I've opened it.", toolCalls: [] },
    );
    const out = await ask("open settings");
    expect(seen).toHaveLength(2);
    expect(out.reply).toMatch(/couldn't confirm/);
  });

  it("takes the model's own done label for a reply, whatever its wording (live 2026-11-29)", async () => {
    // "I need the torch off now" → "Torch is off." with nothing run; no action verb in the
    // request, so the word check never saw it. The label doesn't depend on wording.
    results.push({ ok: true, summary: "Flashlight off.", status: "succeeded" } as ToolResult);
    replies.push(
      {
        text: "",
        toolCalls: [{ id: "r", name: "reply", args: { text: "Torch is off.", done: true } }],
      },
      {
        text: "",
        toolCalls: [{ id: "d", name: "device_control", args: { action: "flashlight_off" } }],
      },
    );
    const out = await ask("I need the torch off now");
    expect(seen[1]!.at(-1)).toMatch(/called no tool/);
    expect(dispatched).toEqual(["device"]);
    expect(out.reply).toBe("Flashlight off.");
  });

  it("lets a labelled plain answer through untouched", async () => {
    replies.push({
      text: "",
      toolCalls: [
        { id: "r", name: "reply", args: { text: "Swipe down and tap Flashlight.", done: false } },
      ],
    });
    const out = await ask("how do I turn on the torch myself?");
    expect(seen).toHaveLength(1);
    expect(out.reply).toBe("Swipe down and tap Flashlight.");
  });

  it("finds an earlier tool result repeated in a reply, from the results themselves", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "please switch on the torch for me" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "h0", name: "device_control", args: { action: "flashlight_on" } }],
      },
      {
        role: "tool",
        toolCallId: "h0",
        toolName: "device_control",
        content: JSON.stringify({ ok: true, summary: "Flashlight on." }),
      },
      { role: "assistant", content: "Flashlight on." },
    ];
    const past = pastResults([...history, { role: "user", content: "torch off" }]);
    expect(past).toEqual(["Flashlight on."]);
    expect(restatesPastResult("Flashlight on.", past, false)).toBe(true);
    expect(
      restatesPastResult("I couldn't finish. Here's what I did get: Flashlight on.", past, false),
    ).toBe(true);
    expect(restatesPastResult("Flashlight on.", past, true)).toBe(false);
    expect(restatesPastResult("I can't read the torch's state.", past, false)).toBe(false);
    // This turn's own results come after the request and don't count as earlier ones.
    expect(
      pastResults([
        { role: "user", content: "x" },
        { role: "tool", content: '{"summary":"Flashlight on."}' },
      ]),
    ).toEqual([]);
  });

  it("leaves questions and genuine tool-backed replies alone", () => {
    expect(claimedWithoutActing("what's the capital of France?", "It's Paris.", false)).toBe(false);
    expect(claimedWithoutActing("set a timer for 5 minutes", "I've set it.", true)).toBe(false);
    expect(claimedWithoutActing("set a timer for 5 minutes", "I've set it.", false)).toBe(true);
    // Live 2026-09-30, no tool call and the wrong show named.
    expect(claimedWithoutActing("Resume", "Resumed — back to *Arcane* on Netflix.", false)).toBe(
      true,
    );
    // Live 2026-10-18: a bare acknowledgement, no tool call, volume unchanged.
    expect(claimedWithoutActing("increase the volume", "OK.", false)).toBe(true);
    expect(claimedWithoutActing("turn on the flashlight", "Sure thing, sir!", false)).toBe(true);
    // An acknowledgement that goes on to say something real is not caught by this rule.
    expect(claimedWithoutActing("set an alarm", "OK — for what time?", false)).toBe(false);
    // Live 2026-10-18: claimed a WhatsApp reply was sent; no tool ran, nothing was sent.
    expect(
      claimedWithoutActing(
        "can you reply to dad's notification by saying that this was a test",
        "Yes, sir. I've sent the reply to Dad on WhatsApp.",
        false,
      ),
    ).toBe(true);
    expect(claimedWithoutActing("call mom", "Calling Mom now.", false)).toBe(true);
    // Live 2026-10-18: no tool ran, Maps never opened.
    expect(
      claimedWithoutActing(
        "can you set a route to the city library?",
        "Got it — routing you to the city library by car.",
        false,
      ),
    ).toBe(true);
    expect(claimedWithoutActing("navigate to the airport", "Sure, which terminal?", false)).toBe(
      false,
    );
  });
});

describe("runTurn — out of tool rounds", () => {
  const call = (id: string) => ({
    text: "",
    toolCalls: [{ id, name: "web_search", args: { query: id } }],
  });

  it("allows a bounded research budget to search, read multiple pages and resolve gaps", async () => {
    for (let n = 0; n < 6; n++) replies.push(call(`source-${n}`));
    replies.push({ text: "Findings with source links.", toolCalls: [] });
    const out = await runTurn([{ role: "user", content: "Research a topic" }], full, {
      ...deps,
      maxToolRounds: 10,
    });
    expect(dispatched).toHaveLength(6);
    expect(out.reply).toBe("Findings with source links.");
    expect(seen.flat().some((s) => s.includes("used every tool call"))).toBe(false);
  });

  it("honours STOP between research rounds", async () => {
    replies.push(call("one"), call("two"));
    const out = await runTurn([{ role: "user", content: "Research a topic" }], full, {
      ...deps,
      maxToolRounds: 10,
      shouldStopPhoneTask: () => dispatched.length > 0,
    });
    expect(dispatched).toHaveLength(1);
    expect(out.reply).toBe("Stopped.");
  });

  it("answers from what the tools found instead of a canned failure", async () => {
    // Live 2026-09-26: "read my Chrome screen and search up the time" ended in
    // "I worked on that but couldn't fully finish it", its search results thrown away.
    replies.push(call("a"), call("b"), call("c"), {
      text: "It starts at 17:00 UTC.",
      toolCalls: [],
    });
    const out = await runTurn(
      [{ role: "user", content: "read my screen and search up what time it starts" }],
      full,
      { ...deps, maxToolRounds: 3 },
    );
    expect(out.reply).toBe("It starts at 17:00 UTC.");
    expect(seen.at(-1)!.at(-1)).toMatch(/used every tool call/);
  });

  it("falls back to the tools' own words when the model still wants to act", async () => {
    replies.push(call("a"), call("b"), call("c"), call("d"));
    const out = await runTurn(
      [{ role: "user", content: "read my screen and search up what time it starts" }],
      full,
      { ...deps, maxToolRounds: 3 },
    );
    expect(out.reply).toMatch(/^I couldn't finish all of that, sir\. Found it: 55\.2 GB used\./);
    expect(dispatched).toHaveLength(3); // the fourth call was never run
  });

  const step = (id: string, name: string, args: Record<string, unknown>) => ({
    text: "",
    toolCalls: [{ id, name, args }],
  });
  const timerSent: ToolResult = {
    ok: true,
    summary: "Sent the 5 minute timer request to your Clock app.",
    verification: { status: "unverified", method: "android_clock_intent_accepted" },
  };

  it("keeps going after an unconfirmed step while the chain progresses", async () => {
    // The timer used to stop the budget growing, so "play lofi" never ran (2026-12-04).
    results.push(
      { ok: true, summary: "Do Not Disturb on." },
      { ok: true, summary: "Flashlight on." },
      { ok: true, summary: "Volume at 30%." },
      timerSent,
      { ok: true, summary: "Playing lofi." },
    );
    replies.push(
      step("a", "device_control", { action: "dnd_on" }),
      step("b", "device_control", { action: "flashlight_on" }),
      step("c", "set_volume", { level: 30 }),
      step("d", "set_timer", { seconds: 300 }),
      step("e", "play_media", { query: "lofi" }),
      { text: "All done.", toolCalls: [] },
    );
    const out = await ask("dnd on, torch on, volume to 30, a 5 minute timer and play lofi");
    expect(dispatched).toEqual(["device", "device", "set_volume", "clock", "play_media"]);
    expect(out.reply).toBe(
      "Here's where that stands, sir: Do Not Disturb on. Flashlight on. Volume at 30%. Not confirmed: Sent the 5 minute timer request to your Clock app. Playing lofi.",
    );
    expect(out.status).toBe("unverified");
  });

  it("says what didn't run when a chain runs out of rounds", async () => {
    results.push(
      { ok: true, summary: "Do Not Disturb on." },
      { ok: true, summary: "Flashlight on." },
      { ok: true, summary: "Volume at 30%." },
      timerSent,
      { ok: true, summary: "Playing lofi." },
      { ok: true, summary: "Brightness 40%." },
    );
    replies.push(
      step("a", "device_control", { action: "dnd_on" }),
      step("b", "device_control", { action: "flashlight_on" }),
      step("c", "set_volume", { level: 30 }),
      step("d", "set_timer", { seconds: 300 }),
      step("e", "play_media", { query: "lofi" }),
      step("f", "device_control", { action: "brightness", value: 40 }),
      // Six rounds is the most a turn gets: the lock is still to do.
      step("g", "device_control", { action: "lock_screen" }),
    );
    const out = await ask(
      "dnd on, torch on, volume to 30, a 5 minute timer, play lofi, brightness 40 and lock the phone",
    );
    expect(dispatched).toHaveLength(6);
    expect(out.reply).toMatch(/^I couldn't finish all of that, sir\. /);
    expect(out.reply).toContain("Brightness 40%.");
  });
});

describe("runTurn — answered about the phone without looking", () => {
  it("sends a phone question back to look instead of answering from memory", async () => {
    // Live 2026-09-26, fallback chat model: "Android 14" for a phone on Android 16.
    replies.push(
      { text: "Phone info: Android 14.", toolCalls: [] },
      {
        text: "",
        toolCalls: [
          {
            id: "c1",
            name: "phone_task",
            args: { goal: "find the Android version", consequence: "look" },
          },
        ],
      },
      { text: "Android 16.", toolCalls: [] },
    );
    const out = await ask("on my phone, check Settings and tell me the Android version");
    expect(dispatched).toEqual(["phone_task"]);
    expect(out.reply).toBe("Android 16.");
    expect(seen[1]!.at(-1)).toMatch(/didn't come from the phone/);
  });

  it("in any language, by the reply's own about_device label", async () => {
    // The English request words can't read Hindi; the model's label can.
    replies.push(
      {
        text: "",
        toolCalls: [
          {
            id: "r",
            name: "reply",
            args: { text: "बैटरी 80% है।", done: false, about_device: true },
          },
        ],
      },
      {
        text: "",
        toolCalls: [
          {
            id: "c1",
            name: "phone_task",
            args: { goal: "read the battery level", consequence: "look" },
          },
        ],
      },
      { text: "बैटरी 64% है।", toolCalls: [] },
    );
    const out = await ask("मेरी बैटरी कितनी है?");
    expect(dispatched).toEqual(["phone_task"]);
    expect(out.reply).toBe("बैटरी 64% है।");
    expect(seen[1]!.at(-1)).toMatch(/didn't come from the device/);
  });

  it("not for general knowledge the label says isn't about the device", async () => {
    replies.push({
      text: "",
      toolCalls: [
        { id: "r", name: "reply", args: { text: "८८४८ मीटर।", done: false, about_device: false } },
      ],
    });
    const out = await ask("एवरेस्ट कितना ऊँचा है?");
    expect(dispatched).toEqual([]);
    expect(out.reply).toBe("८८४८ मीटर।");
  });

  it("only for requests about the phone, and not once a tool ran", () => {
    expect(answeredPhoneWithoutLooking("what's my phone's device name?", false)).toBe(true);
    expect(answeredPhoneWithoutLooking("how long has it been on? check in Settings", false)).toBe(
      true,
    );
    expect(answeredPhoneWithoutLooking("what's the tallest mountain?", false)).toBe(false);
    expect(answeredPhoneWithoutLooking("on my phone, what's the Android version?", true)).toBe(
      false,
    );
  });

  it("without the words 'on my phone'", () => {
    for (const q of [
      "what model is my phone?",
      "is this phone on silent?",
      "what's my battery at",
      "which wifi am I on? my wifi keeps dropping",
      "what android version am I running",
      "how much storage does my device have left",
      // Live 2026-10-18: answered "none" from the previous turn without reading again.
      "can you check my notifications?",
      "any new messages?",
      "do I have unread texts",
    ]) {
      expect(answeredPhoneWithoutLooking(q, false), q).toBe(true);
    }
    for (const q of [
      "what's the capital of France?",
      "tell me a joke",
      "who won the match yesterday",
      "what's the phone number for Pizza Hut?",
    ]) {
      expect(answeredPhoneWithoutLooking(q, false), q).toBe(false);
    }
  });

  it("asks again about the TV the same way", () => {
    // Live 2026-10-19: "nothing playing on the TV" with no tool call.
    expect(answeredTvWithoutLooking("what's on my TV right now?", false)).toBe(true);
    expect(answeredTvWithoutLooking("is the tv on?", false)).toBe(true);
    expect(answeredTvWithoutLooking("what's on my TV right now?", true)).toBe(false);
    expect(answeredTvWithoutLooking("what's a good TV show to watch?", false)).toBe(false);
  });
});

describe("runTurn — load_tools", () => {
  const full = toolPalette({ tier: "gemini", model: "m", keys: { gemini: ["k"] } }).filter((tool) =>
    ["open_application", "manage_schedule", "get_news"].includes(tool.name),
  );
  const call = (id: string, name: string, args: Record<string, unknown>) => ({
    text: "",
    toolCalls: [{ id, name, args }],
  });

  it("adds a group for the rest of the turn without spending a round", async () => {
    replies.push(
      call("l", "load_tools", { groups: "planner" }),
      call("a", "manage_schedule", { action: "get" }),
      call("b", "manage_schedule", { action: "get", day: "tomorrow" }),
      { text: "Two meetings tomorrow, sir.", toolCalls: [] },
    );
    const out = await runTurn(
      [{ role: "user", content: "what's on tomorrow" }],
      turnPalette(full, new Set()),
      deps,
      undefined,
      full,
    );
    expect(seenTools[0]).toEqual(["reply", "open_application", "load_tools"]);
    expect(seenTools[1]).toContain("manage_schedule");
    expect(dispatched).toHaveLength(2); // load_tools itself runs nothing
    expect(out.toolResults).toHaveLength(2);
    expect(out.reply).toBe("Two meetings tomorrow, sir.");
    expect(out.calledTools).toEqual(["load_tools", "manage_schedule", "manage_schedule"]);
    // What the model needed, for the intent log: the group it loaded and called from.
    expect(out.intent).toEqual({ groups: ["planner"] });
  });

  it("reports the class the model's reply gave, for the intent log", async () => {
    replies.push(call("r", "reply", { text: "Hello, sir.", done: false, class: "chat" }));
    const out = await runTurn(
      [{ role: "user", content: "namaste" }],
      turnPalette(full, new Set()),
      deps,
      undefined,
      full,
    );
    expect(out.reply).toBe("Hello, sir.");
    expect(out.intent).toEqual({ class: "chat", groups: [] });
  });

  it("answers a load of an unknown group with the failure", async () => {
    replies.push(call("l", "load_tools", { groups: "nope" }), { text: "OK.", toolCalls: [] });
    await runTurn(
      [{ role: "user", content: "hi" }],
      turnPalette(full, new Set()),
      deps,
      undefined,
      full,
    );
    expect(JSON.parse(seen[1]!.at(-1)!)).toMatchObject({
      ok: false,
      summary: "No such group.",
      status: "failed",
    });
  });
});

describe("runTurn — a turn limited to some tools (a command from the PC)", () => {
  it("never dispatches a tool outside the scope, even one the model names anyway", async () => {
    const scoped = { config: {}, onlyTools: new Set(["set_alarm"]) } as unknown as DispatchDeps;
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "c1", name: "send_message", args: { to: "Mom", text: "hi" } },
          { id: "c2", name: "set_alarm", args: { hour: 7, minute: 0 } },
        ],
      },
      { text: "Alarm set for 7; I can't send messages from here.", toolCalls: [] },
    );
    const out = await runTurn([{ role: "user", content: "alarm at 7 and text mom" }], full, scoped);
    expect(dispatched).toEqual(["clock"]);
    expect(out.toolResults).toHaveLength(1);
    expect(seen[1]!.some((c) => /Not run: that tool isn't available/.test(c))).toBe(true);
  });

  it("says the step it couldn't offer didn't run, whatever the model says", async () => {
    const scoped = { config: {}, onlyTools: new Set(["set_alarm"]) } as unknown as DispatchDeps;
    results.push({
      ok: true,
      summary: "Sent the 07:00 alarm request to your Clock app.",
      verification: { status: "unverified", method: "android_clock_intent_accepted" },
    });
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "c1", name: "set_alarm", args: { hour: 7, minute: 0 } },
          { id: "c2", name: "send_message", args: { to: "Mom", text: "hi" } },
        ],
      },
      { text: "Alarm set and Mom texted.", toolCalls: [] },
    );
    const out = await runTurn([{ role: "user", content: "alarm at 7 and text mom" }], full, scoped);
    expect(dispatched).toEqual(["clock"]);
    expect(out.reply).toBe(
      "Sent the 07:00 alarm request to your Clock app. The rest of that request didn't run.",
    );
  });
});

describe("STOP during a model call", () => {
  it("cancels the call in flight and ends the turn as stopped, running nothing", async () => {
    const stop = new AbortController();
    onReply = () => stop.abort();
    replies.push({
      text: "",
      toolCalls: [{ id: "v", name: "set_volume", args: { level: 40 } }],
    });
    const journal = new WorkflowJournal();
    const out = await runTurn([{ role: "user", content: "Integrate 1/x^9" }], full, {
      ...deps,
      journal,
      signal: stop.signal,
      shouldStopPhoneTask: () => stop.signal.aborted,
    });
    onReply = undefined;
    expect(out.reply).toBe("Stopped.");
    expect(dispatched).toEqual([]);
    expect(journal.list()[0].state).toBe("suspended");
  });

  it("still reports a failed call that nobody stopped", async () => {
    onReply = () => {
      throw new Error("provider down");
    };
    await expect(ask("What's the time?")).rejects.toThrow("provider down");
    onReply = undefined;
  });
});

describe("runTurn — several commands in one request", () => {
  const step = (id: string, name: string, args: Record<string, unknown>) => ({
    text: "",
    toolCalls: [{ id, name, args }],
  });
  const alarmSent: ToolResult = {
    ok: true,
    summary: "Sent the 06:00 alarm request to your Clock app.",
    verification: { status: "unverified", method: "android_clock_intent_accepted" },
  };
  const done = { text: "All done, sir.", toolCalls: [] };

  it("answers a lone alarm in one model call, still unconfirmed", async () => {
    // Android never confirms a Clock request, so a second call could only reword this.
    results.push(alarmSent);
    replies.push(step("a", "set_alarm", { hour: 6, minute: 0 }), done);
    const out = await ask("I have a flight, make sure an alarm wakes me at 6");
    expect(dispatched).toEqual(["clock"]);
    expect(seen).toHaveLength(1);
    expect(out.reply).toBe(alarmSent.summary);
    expect(out.status).toBe("unverified");
  });

  it("runs a relative step as often as it was asked", async () => {
    // "Already completed once", then "caught myself repeating" (2026-12-04).
    results.push(
      { ok: true, summary: "Sent 'next track' to the media player." },
      { ok: true, summary: "Sent 'next track' to the media player." },
      { ok: true, summary: "Sent 'next track' to the media player." },
    );
    replies.push(
      step("a", "device_control", { action: "media_next" }),
      step("b", "device_control", { action: "media_next" }),
      step("c", "device_control", { action: "media_next" }),
      done,
    );
    const out = await ask("skip three songs");
    expect(dispatched).toEqual(["device", "device", "device"]);
    expect(out.reply).not.toContain("repeating");
  });

  it("still won't repeat a relative step whose outcome is unknown", async () => {
    results.push({ ok: false, summary: "Native response lost.", error: "plugin_error" });
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "a", name: "device_control", args: { action: "volume_up" } },
          { id: "b", name: "device_control", args: { action: "volume_up" } },
        ],
      },
      done,
    );
    await ask("volume up twice");
    expect(dispatched).toEqual(["device"]);
  });

  it("runs a phone task after an unconfirmed alarm when it's another step", async () => {
    // Bluetooth was refused as a possible repeat of the alarm (2026-12-04).
    results.push(alarmSent, {
      ok: true,
      summary: "Bluetooth is on.",
      data: { verificationReceipt: `aura.verify.v1:model:${"b".repeat(64)}` },
    });
    replies.push(
      step("a", "set_alarm", { hour: 6, minute: 0 }),
      step("b", "phone_task", { goal: "Turn on Bluetooth", consequence: "change" }),
      done,
    );
    const out = await ask("set an alarm for 6am and turn on bluetooth");
    expect(dispatched).toEqual(["clock", "phone_task"]);
    expect(out.reply).toBe(
      "Here's where that stands, sir: Not confirmed: Sent the 06:00 alarm request to your Clock app. Bluetooth is on.",
    );
  });

  it("says a second phone task in a chain didn't run", async () => {
    results.push({
      ok: true,
      summary: "Wi-Fi is on.",
      data: { verificationReceipt: `aura.verify.v1:model:${"a".repeat(64)}` },
    });
    replies.push(
      step("a", "phone_task", { goal: "Turn on Wi-Fi", consequence: "change" }),
      step("b", "phone_task", { goal: "Turn on Bluetooth", consequence: "change" }),
      { text: "Wi-Fi and Bluetooth are on.", toolCalls: [] },
    );
    const out = await ask("turn on wifi and bluetooth");
    expect(dispatched).toEqual(["phone_task"]);
    expect(out.reply).toBe("I couldn't finish all of that, sir. Wi-Fi is on.");
    expect(out.status).not.toBe("succeeded");
  });

  it("reviews one unconfirmed step when the request asked for more", async () => {
    // The timer ran, the reply claimed DND too, and nothing said DND never ran (2026-12-04).
    results.push({ ...alarmSent, summary: "Sent the 10 minute timer request to your Clock app." });
    replies.push(step("a", "set_timer", { seconds: 600 }), {
      text: "Timer set and Do Not Disturb is on.",
      toolCalls: [],
    });
    const verifyCompletion = vi.fn(async () => ({
      status: "partial" as const,
      completed: ["10 minute timer"],
      remaining: ["Turn on Do Not Disturb"],
    }));
    const out = await runTurn(
      [{ role: "user", content: "set a timer for 10 minutes and turn on do not disturb" }],
      full,
      { ...deps, verifyCompletion },
    );
    expect(verifyCompletion).toHaveBeenCalledOnce();
    expect(out.reply).toBe(
      "I couldn't finish all of that, sir. Not confirmed: Sent the 10 minute timer request to your Clock app. Still unconfirmed: Turn on Do Not Disturb",
    );
  });

  it("says where things stand when the review can't answer", async () => {
    // A reviewer outage turned three steps that all worked into "couldn't finish" (2026-12-04).
    results.push(
      { ok: true, summary: "Do Not Disturb on." },
      { ok: true, summary: "Flashlight on." },
    );
    replies.push(
      {
        text: "",
        toolCalls: [
          { id: "a", name: "device_control", args: { action: "dnd_on" } },
          { id: "b", name: "device_control", args: { action: "flashlight_on" } },
        ],
      },
      done,
    );
    const out = await runTurn([{ role: "user", content: "turn on dnd and the torch" }], full, {
      ...deps,
      verifyCompletion: async () => NOT_REVIEWED,
    });
    expect(out.reply).toBe("Here's where that stands, sir: Do Not Disturb on. Flashlight on.");
    expect(out.status).toBe("unverified");
  });

  it("doesn't let one failed step cost the steps after it", async () => {
    results.push(
      { ok: true, summary: "Flashlight on." },
      { ok: true, summary: "Volume at 30%." },
      { ok: false, summary: "Android refused Do Not Disturb.", error: "denied" },
      { ok: true, summary: "Playing lofi." },
    );
    replies.push(
      step("a", "device_control", { action: "flashlight_on" }),
      step("b", "set_volume", { level: 30 }),
      step("c", "device_control", { action: "dnd_on" }),
      step("d", "play_media", { query: "lofi" }),
      done,
    );
    await ask("torch on, volume to 30, dnd on and play lofi");
    expect(dispatched).toEqual(["device", "set_volume", "device", "play_media"]);
  });

  it("doesn't count more than one round spent loading tools", async () => {
    results.push(
      { ok: true, summary: "Do Not Disturb on." },
      { ok: true, summary: "Top stories: …" },
      { ok: true, summary: "Timer cancelled." },
    );
    replies.push(
      step("a", "device_control", { action: "dnd_on" }),
      step("l1", "load_tools", { groups: "system" }),
      step("b", "get_news", {}),
      step("l2", "load_tools", { groups: "planner" }),
      step("c", "manage_clock", { action: "dismiss_timer" }),
      done,
    );
    await runTurn(
      [{ role: "user", content: "turn on dnd, read me the top stories and kill the timer" }],
      turnPalette(full, new Set()),
      deps,
      undefined,
      full,
    );
    expect(dispatched).toHaveLength(3);
  });
});
