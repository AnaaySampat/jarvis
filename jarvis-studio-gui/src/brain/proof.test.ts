import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LLMReply } from "./providers";

vi.mock("./core", async (original) => (await import("./proof.fake")).withFakeProof(original));
const replies: LLMReply[] = [];
vi.mock("./ask", async (original) => ({
  ...(await original<typeof import("./ask")>()),
  chatOverLadder: async (
    _convo: unknown,
    _tools: unknown,
    _cfg: unknown,
    _onFallback: unknown,
    opts?: { onAnswered?: (route: string) => void },
  ) => {
    opts?.onAnswered?.("groq/chat-model");
    return replies.shift() ?? { text: "Done.", toolCalls: [] };
  },
}));

import {
  addProposed,
  failures,
  forgetLesson,
  lessons,
  noteTool,
  operatorNotes,
  orderRoutes,
  resetProof,
  scorecard,
  setLesson,
  subscribeProof,
  usualPhoneTime,
  type Lesson,
  type Outcome,
} from "./proof";
import { runTurn } from "./loop";
import type { Platform } from "./platform";
import { taskStartLine } from "./taskStartLine";
import { dispatch, type DispatchDeps } from "./tools/dispatch";
import { toolPalette } from "./tools/registry";
import { agentResult } from "./results";
import type { ToolResult } from "./types";

const LEDGER = "jarvis_proof_ledger_v1";
let stored: Map<string, string>;
let full = false;
const ledger = (): Outcome[] => JSON.parse(stored.get(LEDGER) ?? "[]");

beforeEach(() => {
  stored = new Map();
  full = false;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full && k.startsWith("jarvis_")) throw new Error("QuotaExceededError");
      stored.set(k, v);
    },
    removeItem: (k: string) => stored.delete(k),
  });
  replies.length = 0;
  resetProof();
});

const phoneRun = (over: Partial<NonNullable<ToolResult["proof"]>> = {}) => ({
  proof: { app: "Clock", route: "groq/a", cause: "", code: "", ...over },
});
const gaveUp = { error: "incomplete", ...phoneRun({ cause: "model", code: "no_such_control" }) };

describe("one outcome per finished tool, from its receipt", () => {
  it("keeps what the phone operator reported, and whose fault a failure was", () => {
    noteTool("phone_task", "succeeded", phoneRun(), 8_000.4, "gemini/asked-for-it");
    noteTool("phone_task", "unverified", gaveUp, 5_000);
    expect(ledger()).toEqual([
      expect.objectContaining({
        app: "Clock",
        action: "phone_task",
        route: "groq/a",
        status: "verified",
        ms: 8000,
      }),
      expect.objectContaining({ status: "failed", cause: "model" }),
    ]);
    expect(ledger()[0]).not.toHaveProperty("cause");
    expect(failures()).toEqual([
      expect.objectContaining({ app: "Clock", cause: "model", code: "no_such_control" }),
    ]);
  });

  it("counts a tool that handed its work to the operator as the phone task it was", () => {
    noteTool("play_media", "succeeded", phoneRun({ app: "Spotify" }), 1, "gemini/chat");
    expect(ledger()[0]).toMatchObject({ action: "phone_task", app: "Spotify", route: "groq/a" });
  });

  it("never blames a model for a no, a missing permission, the network or a stopped task", () => {
    const told = ["approval_denied", "permission_required", "cancelled", "offline", "no_match"];
    for (const error of told) {
      const result = { ok: false, summary: "No.", error };
      noteTool("send_message", agentResult(result).status, result, 1, "groq/a");
    }
    expect(ledger().map((o) => [o.status, o.cause ?? ""])).toEqual([
      ["blocked", ""],
      ["blocked", ""],
      ["blocked", ""],
      ["failed", "network"],
      ["failed", "tool"],
    ]);
    // The network teaches nothing about an app, and what the user refused isn't a failure.
    expect(failures().map((f) => f.code)).toEqual(["no_match"]);
  });

  it("waits for a send that is parked on its notification", () => {
    noteTool("send_message", "blocked", { error: "approval_parked" }, 1);
    expect(stored.has(LEDGER)).toBe(false);
  });

  it("loses the row and nothing else when storage is full", () => {
    full = true;
    expect(() => noteTool("get_time", "succeeded", {}, 1)).not.toThrow();
  });

  it("tells the screens when something changed", () => {
    const told = vi.fn();
    const stop = subscribeProof(told);
    noteTool("get_time", "succeeded", {}, 1);
    stop();
    noteTool("get_time", "succeeded", {}, 1);
    expect(told).toHaveBeenCalledOnce();
    expect(scorecard()).toMatchObject({ tried: 2, verified: 2 });
  });
});

describe("where outcomes come from", () => {
  const deps = {
    platform: { clock: { setTimer: async () => ({ ok: true, summary: "set" }) } },
    config: { tier: "groq", model: "m", keys: { groq: ["k"] } },
    memory: undefined,
  } as unknown as DispatchDeps;

  it("dispatch counts every tool it finishes, whoever asked", async () => {
    const result = await dispatch({ type: "clock", do: "timer", seconds: 60 }, deps);
    await dispatch({ type: "no_such_type" }, { ...deps, chosenBy: "groq/b" });
    expect(ledger()).toHaveLength(2);
    expect(ledger()[0]).toMatchObject({ app: "", action: "set_timer", route: "" });
    expect(result.ok).toBe(true);
    expect(ledger()[1]).toMatchObject({ status: "failed", route: "groq/b" });
  });

  it("dispatch counts a handler that crashed, and still throws", async () => {
    const broken = {
      ...deps,
      platform: { clock: { setTimer: () => Promise.reject(new Error("boom")) } },
    } as unknown as DispatchDeps;
    await dispatch({ type: "clock", do: "timer", seconds: 60 }, broken).catch(() => undefined);
    expect(ledger()).toHaveLength(1);
    expect(ledger()[0]!.status).not.toBe("verified");
  });

  it("a call the model got wrong is its fault, and never its words", async () => {
    replies.push({
      text: "",
      toolCalls: [{ id: "1", name: "set_volume", args: { level: "SECRET" } }],
    });
    const tools = toolPalette(deps.config).filter((t) => t.name === "set_volume");
    await runTurn([{ role: "user", content: "Set volume" }], tools, {
      ...deps,
      platform: {} as Platform,
    });
    expect(ledger()).toEqual([
      expect.objectContaining({
        action: "set_volume",
        route: "groq/chat-model",
        status: "failed",
        cause: "model",
      }),
    ]);
    expect(JSON.stringify([...stored])).not.toContain('"SECRET"');
  });
});

describe("the order models are tried in", () => {
  const route = (id: string, ranked = true) => ({ id, ranked });
  const routes = [route("groq/a"), route("groq/b"), route("openrouter/c", false)];
  const failing = () => {
    for (let i = 0; i < 5; i++) noteTool("phone_task", "unverified", gaveUp, 1);
  };

  it("moves a ranked model back only for its own failures, and drops nothing", () => {
    expect(orderRoutes(routes, "set a timer")).toEqual([0, 1, 2]);
    failing();
    expect(orderRoutes(routes, "set a timer")).toEqual([1, 0, 2]);
  });

  it("judges a chat turn by the tools its models chose, not by phone tasks", () => {
    failing();
    expect(orderRoutes(routes)).toEqual([0, 1, 2]);
    for (let i = 0; i < 5; i++)
      noteTool("set_volume", "failed", { error: "invalid_tool_call" }, 0, "groq/a");
    expect(orderRoutes(routes)).toEqual([1, 0, 2]);
  });

  it("leaves a model the user picked where it is", () => {
    failing();
    expect(orderRoutes([route("groq/a", false), route("groq/b")], "x")).toEqual([0, 1]);
  });
});

const lesson = (over: Partial<Lesson> = {}): Lesson => ({
  id: "l1",
  made: 1,
  state: "proposed",
  kind: "app_note",
  app: "Clock",
  action: "phone_task",
  route: "",
  issue: "needs_scroll",
  line: "You may need to scroll to find the button.",
  because: 2,
  ...over,
});

describe("lessons", () => {
  it("act only after the user turns them on", () => {
    // Whatever state it arrives in, a proposal is only a proposal.
    addProposed([lesson({ state: "on" })]);
    addProposed([lesson()]);
    expect(lessons()).toEqual([lesson()]);
    expect(operatorNotes()).toEqual([]);
    expect(setLesson("l1", "on")).toBe(true);
    expect(operatorNotes()).toEqual([{ app: "Clock", notes: [lesson().line] }]);
    setLesson("l1", "off");
    expect(operatorNotes()).toEqual([]);
  });

  it("says so when turning one on couldn't be saved", () => {
    addProposed([lesson()]);
    full = true;
    expect(setLesson("l1", "on")).toBe(false);
    expect(operatorNotes()).toEqual([]);
  });

  it("forgetting one also drops the failures behind it, so it isn't suggested again", () => {
    noteTool("phone_task", "unverified", gaveUp, 1);
    noteTool("phone_task", "unverified", { ...gaveUp, ...phoneRun({ app: "Maps" }) }, 1);
    addProposed([lesson()]);
    expect(forgetLesson("l1")).toBe(true);
    expect(lessons()).toEqual([]);
    expect(failures().map((f) => f.app)).toEqual(["Maps"]);
  });
});

describe("how long a phone task usually takes", () => {
  it("is said for an app with three checked tasks, and for no other", () => {
    const start = (goal: string) =>
      taskStartLine({ event: "agent_task", data: { kind: "phone", goal } });
    for (const ms of [30_000, 41_000, 90_000]) noteTool("phone_task", "succeeded", phoneRun(), ms);
    expect(usualPhoneTime("Open the clock and add New York")).toBe(41_000);
    expect(start("Open Clock")).toBe("On it: Open Clock. That usually takes about 40 seconds.");
    expect(start("Open Maps")).toBe("On it: Open Maps.");
  });
});
