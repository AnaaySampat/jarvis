import { describe, it, expect, vi } from "vitest";

let sent: Record<string, unknown> = {};
vi.mock("../tools/httpClient", () => ({
  platformFetch: () => async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body) as Record<string, unknown>;
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }),
      { status: 200 },
    );
  },
}));

import { buildRequest, GeminiProvider, parseResponse } from "./gemini";
import type { BrainConfig } from "../config";
import type { ChatMessage } from "../types";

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
