import { beforeEach, describe, it, expect, vi } from "vitest";

let sent: Record<string, unknown> = {};
const okReply = { candidates: [{ content: { parts: [{ text: "ok" }] } }] };
/** What the next request is answered with, by the model in its URL. */
let answer: (model: string) => unknown = () => okReply;
const asked: string[] = [];
vi.mock("../tools/httpClient", () => ({
  inTauri: () => false,
  platformFetch: () => async (url: string, init: { body: string }) => {
    sent = JSON.parse(init.body) as Record<string, unknown>;
    const model = /models\/([^:]+):/.exec(url)![1]!;
    asked.push(model);
    return new Response(JSON.stringify(answer(model)), { status: 200 });
  },
}));

import { buildRequest, GeminiProvider, parseResponse, SKIP_SIGNATURE } from "./gemini";
import { chatOverLadder } from "../ask";
import { isRetryable, ProviderError } from "../errorClass";
import * as quota from "../quota";
import type { BrainConfig } from "../config";
import type { KV } from "../memory/store";
import type { ChatMessage } from "../types";

beforeEach(() => {
  answer = () => okReply;
  asked.length = 0;
});

describe("gemini buildRequest — forced function calls", () => {
  it("sets mode ANY only when asked and tools are offered", () => {
    const tools = [{ name: "reply", description: "answer" }];
    const user: ChatMessage[] = [{ role: "user", content: "hi" }];
    expect(buildRequest(user, tools, undefined, true)).toMatchObject({
      toolConfig: { functionCallingConfig: { mode: "ANY" } },
    });
    expect(buildRequest(user, tools)).not.toHaveProperty("toolConfig");
    expect(buildRequest(user, [], undefined, true)).not.toHaveProperty("toolConfig");
  });
});

describe("gemini buildRequest — multi-tool-call turns", () => {
  it("merges consecutive tool-result messages into ONE turn with matching functionResponse parts", () => {
    // Reproduces the live Vertex 400 ("number of function response parts is
    // equal to the number of function call parts of the function call turn")
    // seen when a single model turn makes more than one tool call — e.g. "what
    // day is it and what's the weather" calling get_time + get_weather.
    const messages: ChatMessage[] = [
      { role: "user", content: "What day is it and what's the weather?" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "a", name: "get_time", args: {} },
          { id: "b", name: "get_weather", args: {} },
        ],
      },
      { role: "tool", toolCallId: "a", toolName: "get_time", content: '{"ok":true}' },
      { role: "tool", toolCallId: "b", toolName: "get_weather", content: '{"ok":true}' },
    ];

    const req = buildRequest(messages, []);
    const modelTurn = req.contents.find(
      (c) => c.role === "model" && c.parts.some((p: any) => p.functionCall),
    );
    const toolTurns = req.contents.filter(
      (c) => c.role === "user" && c.parts.some((p: any) => p.functionResponse),
    );

    expect(modelTurn?.parts).toHaveLength(2);
    // The critical assertion: exactly ONE user turn carries BOTH function
    // responses, not two separate turns with one apiece.
    expect(toolTurns).toHaveLength(1);
    expect(toolTurns[0].parts).toHaveLength(2);
  });

  it("keeps a single tool call's response as its own one-part turn", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "What time is it?" },
      { role: "assistant", content: "", toolCalls: [{ id: "a", name: "get_time", args: {} }] },
      { role: "tool", toolCallId: "a", toolName: "get_time", content: '{"ok":true}' },
    ];
    const req = buildRequest(messages, []);
    const toolTurns = req.contents.filter(
      (c) => c.role === "user" && c.parts.some((p: any) => p.functionResponse),
    );
    expect(toolTurns).toHaveLength(1);
    expect(toolTurns[0].parts).toHaveLength(1);
  });

  it("does not merge tool results across separate rounds (a plain user message in between)", () => {
    const messages: ChatMessage[] = [
      { role: "assistant", content: "", toolCalls: [{ id: "a", name: "get_time", args: {} }] },
      { role: "tool", toolCallId: "a", toolName: "get_time", content: '{"ok":true}' },
      { role: "user", content: "and the weather?" },
      { role: "assistant", content: "", toolCalls: [{ id: "b", name: "get_weather", args: {} }] },
      { role: "tool", toolCallId: "b", toolName: "get_weather", content: '{"ok":true}' },
    ];
    const req = buildRequest(messages, []);
    const toolTurns = req.contents.filter(
      (c) => c.role === "user" && c.parts.some((p: any) => p.functionResponse),
    );
    expect(toolTurns).toHaveLength(2);
    expect(toolTurns[0].parts).toHaveLength(1);
    expect(toolTurns[1].parts).toHaveLength(1);
  });
});

describe("gemini parseResponse — the output limit", () => {
  it("marks a reply that stopped at MAX_TOKENS as cut off, and only that one", () => {
    const reply = (finishReason: string) =>
      parseResponse({
        candidates: [{ content: { parts: [{ text: "# Notes\n- one" }] }, finishReason }],
      });
    expect(reply("MAX_TOKENS")).toMatchObject({ text: "# Notes\n- one", cutOff: true });
    expect(reply("STOP").cutOff).toBeUndefined();
  });
});

describe("GeminiProvider — a chat round's thinking cap", () => {
  const cfg = { tier: "gemini", model: "gemini-3.6-flash", keys: { gemini: ["k"] } } as BrainConfig;
  const generationConfig = async (model: string, opts: Record<string, unknown>) => {
    sent = {};
    await new GeminiProvider(cfg).chat([{ role: "user", content: "hi" }], [], { model, ...opts });
    return sent.generationConfig;
  };

  it("sends the cap in the form the model's generation takes", async () => {
    expect(await generationConfig("gemini-3.6-flash", { thinking: "low" })).toEqual({
      thinkingConfig: { thinkingLevel: "low" },
    });
    expect(await generationConfig("gemini-2.5-flash", { thinking: "low" })).toEqual({
      thinkingConfig: { thinkingBudget: 1024 },
    });
    expect(await generationConfig("gemini-2.5-flash", { thinking: "minimal" })).toEqual({
      thinkingConfig: { thinkingBudget: 0 },
    });
  });

  it("leaves the model's default when no cap is asked", async () => {
    expect(await generationConfig("gemini-3.6-flash", {})).toBeUndefined();
  });
});

describe("gemini buildRequest — a request's late system note", () => {
  it("joins every system message into systemInstruction, never into the conversation", () => {
    // turnContext puts a request's own note after the history; Gemini has no system role
    // in contents, and a note sent as user text would read as the user's (or, for a
    // WhatsApp request, a stranger's) words.
    const req = buildRequest(
      [
        { role: "system", content: "PROMPT" },
        { role: "user", content: "earlier" },
        { role: "assistant", content: "reply" },
        { role: "system", content: "NOTE" },
        { role: "user", content: "now" },
      ],
      [],
    );
    expect(req.systemInstruction).toEqual({ parts: [{ text: "PROMPT\n\nNOTE" }] });
    expect(req.contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
    expect(JSON.stringify(req.contents)).not.toContain("NOTE");
  });
});

describe("gemini buildRequest — thought signatures in a chained request", () => {
  const FLASH = "gemini-3.6-flash";
  const GROQ = "openai/gpt-oss-120b";
  const user: ChatMessage = { role: "user", content: "torch on, then an alarm for 7" };
  const result = (id: string, name: string): ChatMessage => ({
    role: "tool",
    toolCallId: id,
    toolName: name,
    content: '{"ok":true}',
  });
  /** Each functionCall part's signature, per model content that has calls (null: none). */
  const signatures = (messages: ChatMessage[], model?: string) =>
    buildRequest(messages, [], undefined, true, model)
      .contents.filter((c) => c.role === "model")
      .map((c) =>
        (c.parts as Array<{ functionCall?: unknown; thoughtSignature?: string }>)
          .filter((p) => p.functionCall)
          .map((p) => p.thoughtSignature ?? null),
      )
      .filter((calls) => calls.length);

  it("sends Google's bypass on a step another route answered, and the model's own as it came", () => {
    const messages: ChatMessage[] = [
      user,
      // Round 1: Groq won the 6 s hedge, so no signature.
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "call_a", name: "device_control", args: {}, model: GROQ },
          { id: "call_b", name: "set_alarm", args: {}, model: GROQ },
        ],
      },
      result("call_a", "device_control"),
      result("call_b", "set_alarm"),
      // Round 2: another Gemini model, whose signature is no good to this one.
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "g1",
            name: "get_time",
            args: {},
            thoughtSignature: "S-35",
            model: "gemini-3.5-flash",
          },
        ],
      },
      result("g1", "get_time"),
      // Round 3: this model's own parallel calls (only the first is signed).
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "g2", name: "get_time", args: {}, thoughtSignature: "S-OWN", model: FLASH },
          { id: "g3", name: "get_weather", args: {}, model: FLASH },
        ],
      },
      result("g2", "get_time"),
      result("g3", "get_weather"),
    ];
    expect(signatures(messages, FLASH)).toEqual([
      [SKIP_SIGNATURE, null],
      [SKIP_SIGNATURE],
      ["S-OWN", null],
    ]);
    // The model that made round 2 gets its own signature back; Gemma is sent no bypass.
    expect(signatures(messages, "gemini-3.5-flash")).toEqual([
      [SKIP_SIGNATURE, null],
      ["S-35"],
      [SKIP_SIGNATURE, null],
    ]);
    const asSent = [[null, null], ["S-35"], ["S-OWN", null]];
    expect(signatures(messages, "gemma-4-31b-it")).toEqual(asSent);
    // Without the target model the body is as it always was.
    expect(signatures(messages, undefined)).toEqual(asSent);
  });

  it("leaves calls before the current turn alone: replayed history, and rounds before a note", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "torch off" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "h1_0", name: "device_control", args: {} }],
      },
      result("h1_0", "device_control"),
      { role: "assistant", content: "Flashlight off." },
      user,
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c", name: "device_control", args: {}, model: GROQ }],
      },
      result("c", "device_control"),
    ];
    expect(signatures(messages, FLASH)).toEqual([[null], [SKIP_SIGNATURE]]);
    // The loop's own note is user text, so Google starts a new turn there.
    const noted: ChatMessage[] = [
      ...messages,
      { role: "user", content: "(Automatic check.) Answer now." },
    ];
    expect(signatures(noted, FLASH)).toEqual([[null], [null]]);
  });

  it("knows which model made a call: the provider stamps it, and another model gets the bypass", async () => {
    const cfg = { tier: "gemini", model: FLASH, keys: { gemini: ["k"] } } as BrainConfig;
    answer = () => ({
      candidates: [
        {
          content: {
            parts: [{ functionCall: { name: "get_time", args: {} }, thoughtSignature: "S1" }],
          },
        },
      ],
    });
    const round1 = await new GeminiProvider(cfg).chat([user], [], { model: "gemini-3.5-flash" });
    expect(round1.toolCalls[0]).toMatchObject({
      thoughtSignature: "S1",
      model: "gemini-3.5-flash",
    });
    const convo: ChatMessage[] = [
      user,
      { role: "assistant", content: "", toolCalls: round1.toolCalls },
      result(round1.toolCalls[0]!.id, "get_time"),
    ];
    answer = () => okReply;
    await new GeminiProvider(cfg).chat(convo, [], { model: FLASH });
    expect(JSON.stringify(sent.contents)).toContain(`"thoughtSignature":"${SKIP_SIGNATURE}"`);
    await new GeminiProvider(cfg).chat(convo, [], { model: "gemini-3.5-flash" });
    expect(JSON.stringify(sent.contents)).toContain('"thoughtSignature":"S1"');
  });

  it("numbers calls across replies, so two rounds never share an id", () => {
    const call = { candidates: [{ content: { parts: [{ functionCall: { name: "get_time" } }] } }] };
    const ids = [parseResponse(call), parseResponse(call)].map((r) => r.toolCalls[0]!.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("GeminiProvider — a reply with no answer in it", () => {
  const cfg = { tier: "gemini", model: "gemini-3.6-flash", keys: { gemini: ["k"] } } as BrainConfig;
  const failure = async (reply: unknown) => {
    answer = () => reply;
    return new GeminiProvider(cfg)
      .chat([{ role: "user", content: "torch on" }], [], { model: "gemini-3.6-flash" })
      .then(
        () => null,
        (err: unknown) => err,
      );
  };

  it("is a 400 about this request when the call was malformed or the answer blocked", async () => {
    for (const finishReason of [
      "MALFORMED_FUNCTION_CALL",
      "UNEXPECTED_TOOL_CALL",
      "SAFETY",
      "RECITATION",
    ]) {
      const err = await failure({ candidates: [{ finishReason }] });
      expect(err).toBeInstanceOf(ProviderError);
      expect(err).toMatchObject({ status: 400, detail: `finishReason ${finishReason}` });
    }
    expect(await failure({ promptFeedback: { blockReason: "SAFETY" } })).toMatchObject({
      status: 400,
      detail: "blockReason SAFETY",
    });
  });

  it("is a retryable 502 when it is simply empty, as an empty OpenAI-style 200 is", async () => {
    for (const reply of [
      { candidates: [{ content: { parts: [] }, finishReason: "STOP" }] },
      { candidates: [{ content: { parts: [{ text: "thinking", thought: true }] } }] },
      {},
    ]) {
      const err = await failure(reply);
      expect(err).toMatchObject({ status: 502 });
      expect(isRetryable(err)).toBe(true);
    }
  });

  it("still returns a reply cut off at the output limit", async () => {
    answer = () => ({
      candidates: [{ content: { parts: [{ text: "# Notes" }] }, finishReason: "MAX_TOKENS" }],
    });
    await expect(
      new GeminiProvider(cfg).chat([{ role: "user", content: "notes" }], [], {}),
    ).resolves.toMatchObject({ text: "# Notes", cutOff: true });
  });

  it("moves the ladder to the next model, without benching the one that fumbled", async () => {
    // Taken as an empty answer, a malformed call made the loop ask the same model again.
    const mem = new Map<string, string>();
    const kv: KV = {
      get: (k) => mem.get(k) ?? null,
      set: (k, v) => void mem.set(k, v),
      remove: (k) => void mem.delete(k),
    };
    quota.setStorage(kv);
    quota.reset();
    answer = () =>
      asked.length === 1 ? { candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL" }] } : okReply;
    const tools = [{ name: "reply", description: "answer" }];
    const convo: ChatMessage[] = [{ role: "user", content: "torch on" }];
    await expect(
      chatOverLadder(convo, tools, cfg, undefined, { forceTool: true }),
    ).resolves.toMatchObject({ text: "ok" });
    expect(asked).toHaveLength(2);
    expect(asked[1]).not.toBe(asked[0]);
    expect(quota.usable({ provider: "gemini", model: asked[0]!, keyIndex: 0 })).toBe(true);
  });
});
