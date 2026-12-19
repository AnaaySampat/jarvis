import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainConfig } from "./config";
import type { KV } from "./memory/store";
import { ProviderError } from "./errorClass";
import * as quota from "./quota";
import { catalogModels, setCatalog, setCatalogStorage } from "./providers/catalog";

const chat = vi.fn();
vi.mock("./providers", () => ({ providerFor: () => ({ chat }) }));

const {
  chatOverLadder,
  ExhaustedError,
  rejectsTools,
  fastFirst,
  noteLatency,
  resetLatency,
  OFFLINE_REPLY,
  KEY_REJECTED_REPLY,
} = await import("./ask");

describe("fastFirst", () => {
  const r = (model: string) => ({ provider: "gemini", model, keyIndex: 0 });
  beforeEach(() => resetLatency());

  it("moves a route that was slow lately behind the others, keeping their order", () => {
    noteLatency(r("gemma-4-31b"), 16_600, 1_000);
    const out = fastFirst([r("gemma-4-31b"), r("gemini-2.5-flash"), r("gemma-4-26b")], 2_000);
    expect(out.map((x) => x.model)).toEqual(["gemini-2.5-flash", "gemma-4-26b", "gemma-4-31b"]);
  });

  it("forgets after an hour, and a fast answer clears a slow one", () => {
    noteLatency(r("a"), 20_000, 0);
    expect(fastFirst([r("a"), r("b")], 61 * 60_000)[0]!.model).toBe("a");
    noteLatency(r("a"), 20_000, 0);
    noteLatency(r("a"), 1_000, 1_000); // average 10.5s: still slow
    expect(fastFirst([r("a"), r("b")], 2_000)[0]!.model).toBe("b");
    noteLatency(r("a"), 1_000, 3_000); // average ~5.8s: fast again
    expect(fastFirst([r("a"), r("b")], 4_000)[0]!.model).toBe("a");
  });
});

const cfg: BrainConfig = {
  tier: "groq",
  model: "openai/gpt-oss-120b",
  keys: { groq: ["g1"] },
  autoSwitchModels: false, // one route: the wait is the only way through
};

const tpm429 = () =>
  new ProviderError("groq 429", {
    status: 429,
    retryAfterMs: 6_000,
    detail: "Rate limit reached … on tokens per minute (TPM): Limit 8000. Please try again in 6s.",
  });

function fakeKV(): KV {
  const mem = new Map<string, string>();
  return {
    get: (k) => mem.get(k) ?? null,
    set: (k, v) => void mem.set(k, v),
    remove: (k) => void mem.delete(k),
  };
}

describe("chatOverLadder under a per-minute limit", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    chat.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("waits out a short per-minute bench instead of reporting the quota spent", async () => {
    chat.mockRejectedValueOnce(tpm429()).mockResolvedValueOnce({ text: "hi", toolCalls: [] });
    const reply = chatOverLadder([{ role: "user", content: "hello" }], [], cfg);
    await vi.advanceTimersByTimeAsync(7_000);
    await expect(reply).resolves.toEqual({ text: "hi", toolCalls: [] });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("still gives up honestly when the wait would be long", async () => {
    chat.mockRejectedValue(
      new ProviderError("groq 429", {
        status: 429,
        detail: "Rate limit reached … on requests per day (RPD): Limit 1000",
      }),
    );
    await expect(
      chatOverLadder([{ role: "user", content: "hello" }], [], cfg),
    ).rejects.toBeInstanceOf(ExhaustedError);
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

describe("chatOverLadder says why it gave up", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    chat.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("says offline, not quota, when the phone has no connection", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    // A transport failure (retryable: the route is benched and the ladder runs out).
    chat.mockRejectedValue(new ProviderError("Network request to api.groq.com failed", { status: 0 }));
    const err = await chatOverLadder([{ role: "user", content: "hello" }], [], cfg).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExhaustedError);
    expect((err as Error).message).toBe(OFFLINE_REPLY);
  });

  it("says the key was rejected, on that turn and on the next one that finds it parked", async () => {
    chat.mockRejectedValue(new ProviderError("groq 401", { status: 401, detail: "Invalid API Key" }));
    const ask = () =>
      chatOverLadder([{ role: "user", content: "hello" }], [], cfg).catch((e: unknown) => e);
    expect(((await ask()) as Error).message).toBe(KEY_REJECTED_REPLY);
    expect(chat).toHaveBeenCalledTimes(1);
    // Benched for the day: the next turn asks nothing and still names the key.
    expect(((await ask()) as Error).message).toBe(KEY_REJECTED_REPLY);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("parks a Gemini key refused with a 400, which is how Google says an expired one", async () => {
    const body = (message: string) =>
      JSON.stringify({
        error: {
          code: 400,
          message,
          status: "INVALID_ARGUMENT",
          details: [
            { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" },
          ],
        },
      });
    chat.mockRejectedValue(
      new ProviderError("Gemini 400", {
        status: 400,
        detail: body("API key expired. Please renew the API key."),
      }),
    );
    // With tools on offer too: "renew", "valid" must not read as "this model has no tools".
    const tools = [{ name: "set_timer", description: "" }];
    const ask = () =>
      chatOverLadder([{ role: "user", content: "hello" }], tools, cfg).catch((e: unknown) => e);
    expect(((await ask()) as Error).message).toBe(KEY_REJECTED_REPLY);
    const asked = chat.mock.calls.length;
    expect(((await ask()) as Error).message).toBe(KEY_REJECTED_REPLY);
    expect(chat).toHaveBeenCalledTimes(asked); // parked: the key isn't tried again
  });

  it("goes back to the quota wording once saving keys clears the bench and quota is the reason", async () => {
    chat.mockRejectedValueOnce(new ProviderError("groq 401", { status: 401, detail: "bad key" }));
    await chatOverLadder([{ role: "user", content: "hello" }], [], cfg).catch(() => {});
    quota.clear();
    chat.mockRejectedValue(
      new ProviderError("groq 429", { status: 429, detail: "requests per day (RPD): Limit 1000" }),
    );
    const err = await chatOverLadder([{ role: "user", content: "hello" }], [], cfg).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toMatch(/free quota/);
  });
});

describe("chatOverLadder with a pooled model the key can't call", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    setCatalogStorage(fakeKV());
    chat.mockReset();
  });

  it("moves past a 410 Gone and stops routing to that model", async () => {
    // Live 2026-09-23: NVIDIA answered 410 and the raw "NVIDIA NIM 410" ended the turn.
    setCatalog({ nvidia: ["meta/llama-3.3-70b-instruct", "openai/gpt-oss-20b"] });
    const nv: BrainConfig = {
      tier: "groq",
      model: "openai/gpt-oss-120b",
      keys: { nvidia: ["n1"] },
    };
    chat
      .mockRejectedValueOnce(new ProviderError("NVIDIA NIM 410", { status: 410, detail: "Gone" }))
      .mockResolvedValueOnce({ text: "hello", toolCalls: [] });
    await expect(chatOverLadder([{ role: "user", content: "hi" }], [], nv)).resolves.toEqual({
      text: "hello",
      toolCalls: [],
    });
    expect(catalogModels("nvidia")).not.toContain("meta/llama-3.3-70b-instruct");
  });
});

describe("chatOverLadder after a model's 400", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    setCatalogStorage(fakeKV());
    resetLatency();
    chat.mockReset();
  });

  it("asks the next model instead of ending the turn, and doesn't bench the first", async () => {
    // Live 2026-09-26: Groq's 400 tool_use_failed ended chat turns with "I hit an error".
    const groq: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { groq: ["g1"] } };
    chat.mockImplementation(async (_convo: unknown, _tools: unknown, o: { model: string }) => {
      if (o.model === "openai/gpt-oss-120b") {
        throw new ProviderError("Groq 400", {
          status: 400,
          detail: '{"error":{"message":"Failed to call a function.","code":"tool_use_failed"}}',
        });
      }
      return { text: "hello", toolCalls: [] };
    });
    await expect(chatOverLadder([{ role: "user", content: "hi" }], [], groq)).resolves.toEqual({
      text: "hello",
      toolCalls: [],
    });
    expect(quota.usable({ provider: "groq", model: "openai/gpt-oss-120b", keyIndex: 0 })).toBe(true);
  });
});

describe("chatOverLadder and a per-minute token window", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    resetLatency();
    chat.mockReset();
  });

  it("asks a key with room first when the last reply said the other's minute is nearly spent", async () => {
    // Groq's round after a tool result: the first key's own 200 said 900 tokens were
    // left this minute. Sending a ~6k-token prompt there only bought a 429.
    const twoKeys: BrainConfig = { ...cfg, keys: { groq: ["g1", "g2"] } };
    const bag = (h: Record<string, string>) => ({ get: (name: string) => h[name] ?? null });
    quota.noteResponse(
      { provider: "groq", model: "openai/gpt-oss-120b", keyIndex: 0 },
      200,
      bag({ "x-ratelimit-remaining-tokens": "900", "x-ratelimit-reset-tokens": "20s" }),
    );
    const asked: number[] = [];
    chat.mockImplementation(async (_c: unknown, _t: unknown, o: { keyIndex: number }) => {
      asked.push(o.keyIndex);
      return { text: "done", toolCalls: [] };
    });
    const long = [{ role: "user" as const, content: "x".repeat(24_000) }];
    await expect(chatOverLadder(long, [], twoKeys)).resolves.toEqual({ text: "done", toolCalls: [] });
    expect(asked).toEqual([1]);
    // A short request still fits the first key's 900, so it keeps its place.
    asked.length = 0;
    await chatOverLadder([{ role: "user", content: "hi" }], [], twoKeys);
    expect(asked).toEqual([0]);
  });
});

describe("chatOverLadder with a photo attached", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    resetLatency();
    chat.mockReset();
  });
  const photo = [{ role: "user" as const, content: "what is this?", images: ["AAAA"] }];

  it("asks only Google's models, which can see it", async () => {
    const both: BrainConfig = {
      tier: "groq",
      model: "openai/gpt-oss-120b",
      keys: { groq: ["g1"], gemini: ["k1"] },
    };
    chat.mockResolvedValue({ text: "A cat.", toolCalls: [] });
    await chatOverLadder(photo, [], both);
    expect(chat.mock.calls[0]![2].model).toMatch(/^(gemini|gemma)/);
  });

  it("says a Google key is needed instead of answering unseen", async () => {
    await expect(chatOverLadder(photo, [], cfg)).rejects.toThrow(/needs a Gemini or Vertex AI route/);
    expect(chat).not.toHaveBeenCalled();
  });
  it("refuses a PDF on text-only routes rather than answering it unread", async () => {
    const doc = { mime: "application/pdf", data: "JVBERi0x" };
    const pdf = [{ role: "user" as const, content: "Summarise this", docs: [doc] }];
    await expect(chatOverLadder(pdf, [], cfg)).rejects.toThrow(/PDFs/);
    expect(chat).not.toHaveBeenCalled();
  });
  it("keeps a tool screenshot on image-capable clients throughout provider fallback", async () => {
    const both: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { groq: ["g"], gemini: ["k"] } };
    const screenshot = [{ role: "tool" as const, toolName: "take_screenshot", toolCallId: "shot", content: "Captured.", images: ["PIXELS"] }];
    chat.mockRejectedValueOnce(new ProviderError("bad model", { status: 400 }));
    chat.mockResolvedValue({ text: "I can see the screen.", toolCalls: [] });
    await chatOverLadder(screenshot, [], both);
    expect(chat.mock.calls.length).toBeGreaterThan(1);
    expect(chat.mock.calls.every((call) => /^(gemini|gemma)/.test(call[2].model))).toBe(true);
    expect(chat.mock.calls.every((call) => call[0][0].images[0] === "PIXELS")).toBe(true);
  });
  it("refuses an unseen tool screenshot on a pinned text-only provider", async () => {
    await expect(chatOverLadder([{ role: "tool", content: "Screen", images: ["PIXELS"] }], [], cfg))
      .rejects.toThrow(/Gemini or Vertex AI route/);
    expect(chat).not.toHaveBeenCalled();
  });
});

describe("chatOverLadder hedging a slow route", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    setCatalogStorage(fakeKV());
    resetLatency();
    chat.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("asks the next model after 6s and takes the first answer", async () => {
    // Live 2026-09-26: gemma-4-31b took 25.7s on a chat turn; the next route took ~1.6s.
    setCatalog({ nvidia: ["slow/model", "fast/model"] });
    const nv: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { nvidia: ["n1"] } };
    let slowSignal: AbortSignal | undefined;
    chat.mockImplementation((_c: unknown, _t: unknown, o: { model: string; signal?: AbortSignal }) =>
      o.model === "slow/model"
        ? ((slowSignal = o.signal), new Promise((r) => setTimeout(() => r({ text: "late", toolCalls: [] }), 25_000)))
        : new Promise((r) => setTimeout(() => r({ text: "fast", toolCalls: [] }), 1_500)),
    );
    const onRouteEvent = vi.fn();
    const reply = chatOverLadder([{ role: "user", content: "open settings" }], [], nv, undefined, { onRouteEvent });
    await vi.advanceTimersByTimeAsync(7_600);
    await expect(reply).resolves.toEqual({ text: "fast", toolCalls: [] });
    expect(slowSignal?.aborted).toBe(true); // the loser is cancelled
    expect(onRouteEvent.mock.calls.flat()).toEqual(["request", "hedge", "request", "fallback"]);
    // …and the slow model now goes behind the fast one.
    expect(fastFirst([{ provider: "nvidia", model: "slow/model", keyIndex: 0 },
      { provider: "nvidia", model: "fast/model", keyIndex: 0 }])[0]!.model).toBe("fast/model");
  });

  it("doesn't hedge a route that answers in time", async () => {
    setCatalog({ nvidia: ["a/model", "b/model"] });
    const nv: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { nvidia: ["n1"] } };
    chat.mockImplementation(() => new Promise((r) => setTimeout(() => r({ text: "ok", toolCalls: [] }), 2_000)));
    const onRouteEvent = vi.fn();
    const reply = chatOverLadder([{ role: "user", content: "hi" }], [], nv, undefined, { onRouteEvent });
    await vi.advanceTimersByTimeAsync(2_100);
    await expect(reply).resolves.toEqual({ text: "ok", toolCalls: [] });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(onRouteEvent.mock.calls.flat()).toEqual(["request"]);
  });

  it("reports every request as it settles, with why a failed one failed", async () => {
    setCatalog({ nvidia: ["slow/model", "fast/model"] });
    const nv: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { nvidia: ["n1"] } };
    const denied = new ProviderError("400", {
      status: 400, detail: '{"error":{"message":"Function calling is not enabled for models/x"}}' });
    chat.mockImplementation((_c: unknown, _t: unknown, o: { model: string }) =>
      o.model === "slow/model"
        ? new Promise((_, no) => setTimeout(() => no(denied), 8_000))
        : new Promise((r) => setTimeout(() => r({ text: "fast", toolCalls: [] }), 1_500)));
    const attempts: string[] = [];
    const onAttempt = (line: string) => attempts.push(line);
    const hedged = chatOverLadder([{ role: "user", content: "hi there" }], [], nv, undefined, { onAttempt });
    await vi.advanceTimersByTimeAsync(8_100);
    await expect(hedged).resolves.toEqual({ text: "fast", toolCalls: [] });
    // The hedge won, so the slow one was cancelled before its own failure counted.
    expect(attempts).toEqual(["fast/model ok 1.5s", "slow/model no answer, cancelled at 7.5s"]);

    // Unhedged, the failure is reported with the provider's reason.
    resetLatency();
    attempts.length = 0;
    const alone = chatOverLadder([{ role: "user", content: "hi there" }], [], nv, undefined,
      { onAttempt, longWrite: true });
    await vi.advanceTimersByTimeAsync(9_600);
    await expect(alone).resolves.toEqual({ text: "fast", toolCalls: [] });
    expect(attempts).toEqual([
      "slow/model HTTP 400 (Function calling is not enabled for models/x) 8.0s",
      "fast/model ok 1.5s",
    ]);
  });

  it("moves straight on from an overloaded model: no waiting out a hung hedge, no model asked twice", async () => {
    // Replays a live trace (2026-11-30): with Gemini overloaded a photo question took 58s.
    // Two keys for c: its 503 is the model's, so the second key mustn't be asked this pass.
    setCatalog({ openrouter: ["a/model", "b/model"], nvidia: ["c/model", "d/model"] });
    const nv: BrainConfig = {
      tier: "groq", model: "openai/gpt-oss-120b", keys: { openrouter: ["o1"], nvidia: ["n1", "n2"] } };
    const busy = () => new ProviderError("503", { status: 503, detail: "The model is overloaded." });
    const plan: Record<string, [number, unknown]> = {
      "a/model": [7_900, busy()],
      "b/model": [30_000, new Error("Network request to x failed: no response")],
      "c/model": [2_100, busy()],
      "d/model": [4_700, { text: "a whiteboard", toolCalls: [] }],
    };
    chat.mockImplementation((_c: unknown, _t: unknown, o: { model: string }) => new Promise((ok, no) => {
      const [ms, outcome] = plan[o.model]!;
      setTimeout(() => (outcome instanceof Error ? no(outcome) : ok(outcome)), ms);
    }));
    const attempts: string[] = [];
    const reply = chatOverLadder([{ role: "user", content: "What's in this photo?" }], [], nv, undefined,
      { onAttempt: (line) => attempts.push(line) });
    // a 0–7.9s (hedged by b at 6s); c starts the moment a fails; d the moment c does.
    await vi.advanceTimersByTimeAsync(14_800);
    await expect(reply).resolves.toEqual({ text: "a whiteboard", toolCalls: [] });
    expect(attempts).toEqual([
      "a/model HTTP 503 7.9s", "c/model HTTP 503 2.1s", "d/model ok 4.7s",
      "b/model no answer, cancelled at 8.7s",
    ]);
    expect(chat.mock.calls.map((c) => c[2].model)).toEqual(["a/model", "b/model", "c/model", "d/model"]);
  });

  it("a hedge failing for good doesn't end a turn the first model is about to answer", async () => {
    setCatalog({ nvidia: ["first/model", "hedge/model"] });
    const nv: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { nvidia: ["n1"] } };
    // 402 (no credits) isn't one the ladder routes around.
    const broke = new ProviderError("402", { status: 402, detail: "Insufficient credits" });
    chat.mockImplementation((_c: unknown, _t: unknown, o: { model: string }) =>
      o.model === "first/model"
        ? new Promise((r) => setTimeout(() => r({ text: "answer", toolCalls: [] }), 7_000))
        : new Promise((_, no) => setTimeout(() => no(broke), 500)));
    const reply = chatOverLadder([{ role: "user", content: "hi there" }], [], nv);
    await vi.advanceTimersByTimeAsync(7_100);
    await expect(reply).resolves.toEqual({ text: "answer", toolCalls: [] });
  });

  it("lets a long write take its time: no second model, and the route isn't marked slow", async () => {
    setCatalog({ nvidia: ["writer/model", "other/model"] });
    const nv: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { nvidia: ["n1"] } };
    chat.mockImplementation(() => new Promise((r) => setTimeout(() => r({ text: "<html>", toolCalls: [] }), 40_000)));
    const reply = chatOverLadder([{ role: "user", content: "Build a page" }], [], nv, undefined, { longWrite: true });
    await vi.advanceTimersByTimeAsync(40_100);
    await expect(reply).resolves.toEqual({ text: "<html>", toolCalls: [] });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(fastFirst([{ provider: "nvidia", model: "writer/model", keyIndex: 0 },
      { provider: "nvidia", model: "other/model", keyIndex: 0 }])[0]!.model).toBe("writer/model");
  });
});

describe("chatOverLadder capping a chat round's thinking", () => {
  beforeEach(() => {
    quota.setStorage(fakeKV());
    quota.reset();
    resetLatency();
    chat.mockReset();
    chat.mockResolvedValue({ text: "ok", toolCalls: [] });
  });
  const groq: BrainConfig = { tier: "groq", model: "openai/gpt-oss-120b", keys: { groq: ["g1"] } };
  const thinkingFor = async (content: string, opts?: { capThinking?: boolean }) => {
    chat.mockClear();
    await chatOverLadder([{ role: "user", content }], [], groq, undefined, opts);
    return chat.mock.calls[0]![2].thinking;
  };

  it("caps it by the request's class, leaving a very-smart request the model's default", async () => {
    expect(await thinkingFor("hi", { capThinking: true })).toBe("minimal");
    expect(await thinkingFor("turn on the flashlight", { capThinking: true })).toBe("low");
    expect(
      await thinkingFor("compare these two phones for me", { capThinking: true }),
    ).toBeUndefined();
  });

  it("leaves callers that don't ask for it (the completion review, the writer) alone", async () => {
    expect(await thinkingFor("turn on the flashlight")).toBeUndefined();
    await chatOverLadder([{ role: "user", content: "Build a page" }], [], groq, undefined, {
      longWrite: true,
    });
    expect(chat.mock.calls.at(-1)![2]).not.toHaveProperty("thinking");
  });
});

describe("rejectsTools", () => {
  const e400 = (detail: string) => new ProviderError("400", { status: 400, detail });
  it("marks only a model that says it can't call tools", () => {
    expect(rejectsTools(e400("Function calling is not enabled for models/gemma-4-31b-it"))).toBe(true);
    expect(rejectsTools(e400("This model does not support tools"))).toBe(true);
    // Request-shaped 400s that merely mention tools must not bench the model forever.
    expect(
      rejectsTools(
        e400("Please ensure that function call turn comes immediately after a user turn"),
      ),
    ).toBe(false);
    expect(rejectsTools(e400("Invalid JSON payload: tools[0].function_declarations"))).toBe(false);
  });
});
