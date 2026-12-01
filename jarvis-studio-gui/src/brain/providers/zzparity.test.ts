// TEMPORARY differential test (deleted before commit): old TS vs the Rust-backed facades.
import { describe, expect, it, vi, afterEach } from "vitest";

let reply: { status: number; body: string } = { status: 200, body: "{}" };
let sent: string[] = [];
vi.mock("../tools/httpClient", () => ({
  platformFetch: () => async (_url: string, init: { body?: string }) => {
    const listing = (globalThis as { __listing?: (u: string) => unknown }).__listing;
    if (listing) return new Response(JSON.stringify(listing(_url)), { status: 200 });
    if (init?.body) sent.push(init.body);
    return new Response(reply.body, { status: reply.status });
  },
}));

import * as oldG from "./zzold_gemini";
import * as newG from "./gemini";
import * as oldO from "./zzold_openaiCompat";
import * as newO from "./openaiCompat";
import * as oldC from "./zzold_catalog";
import * as newC from "./catalog";
import * as oldM from "./zzold_models";
import * as newM from "./models";
import { toolPalette } from "../tools/registry";
import type { BrainConfig } from "../config";
import type { ChatMessage } from "../types";
import openrouterModels from "./openrouter-models.fixture.json";

let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;

const STRINGS = ["", "hi", " spaced ", "é😀 x", 'q"u\\o\n\t\u0001te', "{\"ok\":true,\"9\":1,\"a\":[1,2.5]}", "42", "null", "[1,2]", "plain words", "\"str\""];
const ARGS = [{}, { b: 1, a: 2 }, { "10": "x", z: { y: 1, "2": [0.000001, 1e21, -0, 1e-7] } }, { s: "é😀\n" }, undefined, { n: null, t: true }];

function randomMessage(): ChatMessage {
  const role = pick(["system", "user", "assistant", "tool", "tool", "assistant"] as const);
  const m: ChatMessage = { role, content: pick(STRINGS) };
  if (role === "tool") {
    if (rnd() < 0.7) m.toolName = pick(["get_time", "", "x"]);
    if (rnd() < 0.7) m.toolCallId = pick(["a", "", "id9"]);
  }
  if (role === "assistant" && rnd() < 0.6) {
    m.toolCalls = Array.from({ length: Math.floor(rnd() * 3) }, (_, i) => ({
      id: rnd() < 0.8 ? `c${i}` : (undefined as unknown as string),
      name: pick(["set_alarm", "get_time", ""]),
      args: pick(ARGS) as Record<string, unknown>,
      ...(rnd() < 0.5 ? { thoughtSignature: pick(["", "sig=="]) } : {}),
    }));
  }
  if (rnd() < 0.2) m.images = Array.from({ length: Math.floor(rnd() * 3) }, (_, i) => `IMG${i}${"A".repeat(i)}`);
  if (role === "user" && rnd() < 0.2) m.docs = [{ mime: "application/pdf", data: "PDFDATA" }];
  if (rnd() < 0.2) m.display = "shown";
  return m;
}

const cfgFull = { tier: "gemini", keys: { gemini: ["k"] } } as unknown as BrainConfig;
const palette = toolPalette(cfgFull as never);

function outcome(f: () => unknown): string {
  try {
    return JSON.stringify(f());
  } catch (e) {
    return `THROW`;
  }
}

async function outcomeAsync(f: () => Promise<unknown>): Promise<string> {
  try {
    return JSON.stringify(await f());
  } catch (e) {
    const err = e as { message?: string; status?: number; detail?: string; name?: string };
    if (err?.name === "ProviderError") return `PE ${err.message} ${err.status} ${err.detail}`;
    return "THROW";
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("parity", () => {
  it("gemini buildRequest", () => {
    expect(palette.length).toBeGreaterThan(10);
    for (let i = 0; i < 3000; i++) {
      const msgs = Array.from({ length: Math.floor(rnd() * 12) }, randomMessage);
      const tools = rnd() < 0.5 ? palette.slice(0, Math.floor(rnd() * palette.length)) : [];
      const gc = pick([undefined, { maxOutputTokens: 5 }, { thinkingConfig: { thinkingBudget: 0 }, z: 1, a: 2 }]);
      const force = pick([undefined, true, false]);
      const a = outcome(() => oldG.buildRequest(msgs, tools, gc, force));
      const b = outcome(() => newG.buildRequest(msgs, tools, gc, force));
      expect(b).toBe(a);
    }
  });

  it("gemini chat bodies (genConfig per model and opts)", async () => {
    reply = { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: "x" }] } }] }) };
    const msgs: ChatMessage[] = [{ role: "user", content: "hi" }];
    for (const model of ["gemini-2.5-flash", "gemini-3.5-flash", "gemma-4-31b-it", "gemini-1.5-pro", "GEMINI-2.5-pro", "gemini-9x"]) {
      for (const maxOutputTokens of [undefined, 0, 256, -3, 1.5]) {
        for (const disableThinking of [undefined, true, false]) {
          for (const forceTool of [undefined, true]) {
            const opts = { model, maxOutputTokens, disableThinking, forceTool };
            sent = [];
            const ra = await outcomeAsync(() => new oldG.GeminiProvider(cfgFull).chat(msgs, palette.slice(0, 3), opts));
            const rb = await outcomeAsync(() => new newG.GeminiProvider(cfgFull).chat(msgs, palette.slice(0, 3), opts));
            expect(rb).toBe(ra);
            expect(sent[1]).toBe(sent[0]);
          }
        }
      }
    }
  });

  it("gemini parseResponse", () => {
    const parts = [
      { text: "a" }, { text: " b ", thought: true }, { text: "c", thought: "yes" }, { text: 5 },
      { functionCall: { name: "f", args: { b: 1, a: 2 } }, thoughtSignature: "s" },
      { functionCall: { name: "g" } }, { functionCall: { name: "h", args: null } },
      { functionCall: { name: "i", args: "{\"x\":1}" } }, { functionCall: { name: "j", args: "[1]" } },
      { functionCall: "str" }, { functionCall: 0 },
      { functionCall: [] }, { functionCall: {}, thoughtSignature: 3 }, "x", 5, [], {},
    ];
    const shapes: unknown[] = [
      null, {}, { candidates: [] }, { candidates: "abc" }, { candidates: [{}] },
      { candidates: [{ content: { parts: "abc" } }] }, { candidates: [{ content: { parts: 5 } }] },
      { candidates: [{ content: { parts: [null] } }] }, { candidates: [{ content: null }] },
      { candidates: { "0": { content: { parts: [{ text: "obj-index" }] } } } },
      { candidates: [{ finishReason: "MAX_TOKENS" }] },
    ];
    for (let i = 0; i < 2000; i++) {
      shapes.push({
        candidates: [{
          content: { parts: Array.from({ length: Math.floor(rnd() * 6) }, () => pick(parts)) },
          ...(rnd() < 0.3 ? { finishReason: pick(["MAX_TOKENS", "STOP", 1]) } : {}),
        }],
      });
    }
    for (const json of shapes) {
      expect(outcome(() => newG.parseResponse(json as never))).toBe(outcome(() => oldG.parseResponse(json as never)));
    }
  });

  it("openai chat bodies and replies", async () => {
    const keys = { groq: ["k"], mistral: ["k"], nvidia: ["k"], openrouter: ["k"] };
    const cfg = { keys, model: "m" } as unknown as BrainConfig;
    const replies: Array<{ status: number; body: unknown }> = [
      { status: 200, body: { choices: [{ message: { content: " Hello. " } }] } },
      { status: 200, body: { choices: [{ message: { content: null } , finish_reason: "stop" }] } },
      { status: 200, body: { choices: [{ message: { content: "x" }, finish_reason: "length" }] } },
      { status: 200, body: { choices: [{ message: { content: null, tool_calls: [{ id: "x", function: { name: "f", arguments: "{\"b\":1,\"a\":[1e21]}" } }, { function: { name: "g" } }, {}, { id: null, function: { arguments: "{bad" } }, { id: "5", function: { name: "9", arguments: {} } }, 3] } }] } },
      { status: 200, body: { choices: [{ message: { tool_calls: {} } }] } },
      { status: 200, body: { choices: [{ message: { tool_calls: [null] } }] } },
      { status: 200, body: { choices: [{ message: { content: 5 } }] } },
      { status: 200, body: { choices: [{ message: "str" }] } },
      { status: 200, body: null },
      { status: 200, body: { error: { message: "upstream" } } },
      { status: 200, body: { choices: [{ message: { content: "  " , tool_calls: [] } }] } },
      { status: 400, body: { error: { code: "tool_use_failed", failed_generation: " Paris. " } } },
      { status: 400, body: { error: { code: "tool_use_failed", failed_generation: "<function=x>" } } },
      { status: 429, body: { error: { message: "rate" } } },
    ];
    const base: ChatMessage[] = [{ role: "user", content: "hi" }];
    for (const id of ["groq", "openrouter", "mistral", "nvidia"] as const) {
      for (let i = 0; i < 60; i++) {
        const msgs = rnd() < 0.3 ? base : Array.from({ length: Math.floor(rnd() * 10) }, randomMessage);
        const tools = rnd() < 0.5 ? palette.slice(0, Math.floor(rnd() * 8)) : [];
        const r = pick(replies);
        reply = { status: r.status, body: JSON.stringify(r.body) };
        const opts = {
          model: pick(["m", "openai/gpt-oss-120b", "qwen/qwen3-32b", "gemini-2.5-flash", "llama-3.3-70b"]),
          maxOutputTokens: pick([undefined, 0, 512, 1.5]),
          disableThinking: pick([undefined, true, false]),
          forceTool: pick([undefined, true, false]),
        };
        sent = [];
        const ra = await outcomeAsync(() => new oldO.OpenAICompatProvider(cfg, id).chat(msgs, tools, opts));
        const rb = await outcomeAsync(() => new newO.OpenAICompatProvider(cfg, id).chat(msgs, tools, opts));
        expect(rb).toBe(ra);
        expect(sent[1]).toBe(sent[0]);
        for (const model of ["openai/gpt-oss-20b", "llama", "qwen-x", "gemma-3"]) {
          const wa = await new oldO.OpenAICompatProvider(cfg, id).wire({ model, keyIndex: 0 });
          const wb = await new newO.OpenAICompatProvider(cfg, id).wire({ model, keyIndex: 0 });
          expect(JSON.stringify(wb)).toBe(JSON.stringify(wa));
        }
      }
    }
  });

  it("wordsInsteadOfCall", () => {
    const details = ["", "null", "5", "[]", "not json", '{"error":null}', '{"error":"x"}',
      '{"error":{"code":"tool_use_failed","failed_generation":"  words  "}}',
      '{"error":{"code":"tool_use_failed","failed_generation":"[x"}}',
      '{"error":{"code":"tool_use_failed","failed_generation":" {x"}}',
      '{"error":{"code":"tool_use_failed","failed_generation":"a <function=x>"}}',
      '{"error":{"code":"tool_use_failed","failed_generation":5}}',
      '{"error":{"code":"other","failed_generation":"w"}}'];
    for (const d of details) expect(newO.wordsInsteadOfCall(d)).toBe(oldO.wordsInsteadOfCall(d));
  });

  it("pickers", () => {
    const ids = ["a/m-70b:free", "b/m-8b:free", "c/x-1.5b:free", "d/unsized:free", "e/coder-32b:free", "f/m-120b-a12b:free",
      "meta/llama-3.3-70b-instruct", "x/chat-30b", "y/gpt-oss-120b", "mistral-small-latest", "mistral-large-latest",
      "z/model-26b-a4b:free", "q/vision-90b-instruct", "w/lite-40b-chat", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      "a-7b-8b-instruct", "m:free", "x.12b.instruct", "g/gemma-4-31b-it:free", "n/nano-30b:free"];
    const listings: unknown[] = [openrouterModels, null, {}, { data: [] }, { data: "abc" }, { data: {} }, { data: [null, 5, "s", []] }];
    for (let i = 0; i < 1500; i++) {
      listings.push({
        data: Array.from({ length: Math.floor(rnd() * 14) }, () => ({
          id: rnd() < 0.95 ? pick(ids) : 5,
          ...(rnd() < 0.8 ? { supported_parameters: pick([["tools"], [], ["tools", "x"], "tools", null]) } : {}),
          ...(rnd() < 0.5 ? { capabilities: pick([{ completion_chat: true, function_calling: true }, { function_calling: false }, { completion_chat: false }, null, "x"]) } : {}),
          ...(rnd() < 0.2 ? { deprecation: pick(["2026", null, "", 0, {}]) } : {}),
        })),
      });
    }
    for (const l of listings) {
      for (const k of ["pickOpenRouter", "pickMistral", "pickNvidia"] as const) {
        expect(outcome(() => newC[k](l as never))).toBe(outcome(() => oldC[k](l as never)));
      }
    }
  });

  it("model listings", async () => {
    const gem = [
      { models: [
        { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-3.5-flash", displayName: "", supportedGenerationMethods: ["generateContent", "x"] },
        { name: "models/gemini-10-flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemma-4-31b-it", displayName: "Seven", supportedGenerationMethods: "generateContent" },
        { name: "models/gemini-2.5-flash-preview", supportedGenerationMethods: ["generateContent"] },
        { name: "models/embedding", supportedGenerationMethods: ["embedContent"] },
        { name: ["gemini-arr"], supportedGenerationMethods: ["generateContent"] },
        { supportedGenerationMethods: ["generateContent"] }, "s",
      ] },
      { models: [null] }, { models: [{ supportedGenerationMethods: 3 }] }, { models: "abc" }, { models: {} }, {}, null,
    ];
    const groq = [
      { data: [{ id: "openai/gpt-oss-20b" }, { id: "whisper-large-v3" }, { id: "" }, {}, { id: 5 }, "s", { id: "llama-3.3-70b" }] },
      { data: [null] }, { data: "x" }, { data: {} }, null,
    ];
    for (const g of gem) {
      for (const q of groq) {
        const results: string[] = [];
        for (const discover of [oldM.discoverModels, newM.discoverModels]) {
          (globalThis as { __listing?: (u: string) => unknown }).__listing = (url) =>
            String(url).includes("groq") ? q : g;
          results.push(await outcomeAsync(() => discover({ gemini: "k", groq: "g" })));
          delete (globalThis as { __listing?: unknown }).__listing;
        }
        expect(results[1]).toBe(results[0]);
      }
    }
  });
});
