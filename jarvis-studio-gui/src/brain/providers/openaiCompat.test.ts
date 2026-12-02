import { describe, it, expect, vi } from "vitest";

let body: unknown = null;
let status = 200;
let sent: Record<string, unknown> = {};
vi.mock("../tools/httpClient", () => ({
  platformFetch: () => async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body) as Record<string, unknown>;
    return new Response(JSON.stringify(body), { status });
  },
}));

import { OpenAICompatProvider, wordsInsteadOfCall } from "./openaiCompat";
import { isRetryable, ProviderError } from "../errorClass";
import type { BrainConfig } from "../config";

const cfg = { keys: { openrouter: ["k"] } } as unknown as BrainConfig;
const ask = () =>
  new OpenAICompatProvider(cfg, "openrouter").chat([{ role: "user", content: "hi" }], [], {
    model: "some/model:free",
  });

describe("OpenAICompatProvider — empty replies", () => {
  it("refuses tool images rather than silently dropping their pixels", async () => {
    await expect(
      new OpenAICompatProvider(cfg, "openrouter").chat(
        [{ role: "tool", content: "Screen", images: ["PIXELS"] }],
        [],
        { model: "some/model:free" },
      ),
    ).rejects.toThrow(/cannot send images/);
  });
  it("preserves malformed tool arguments as an error for the execution boundary", async () => {
    body = {
      choices: [
        {
          message: {
            content: null,
            tool_calls: [{ id: "x", function: { name: "set_alarm", arguments: "{not-json" } }],
          },
        },
      ],
    };
    const reply = await ask();
    expect(reply.toolCalls[0]).toMatchObject({ name: "set_alarm", args: {} });
    expect(reply.toolCalls[0]!.argumentError).toBeTruthy();
  });
  it("treats a 200 with no text and no tool calls as a retryable failure", async () => {
    // Seen live 2026-09-23: OpenRouter's free nemotron answered 200 with nothing in it.
    body = { choices: [{ message: { role: "assistant", content: null }, finish_reason: "stop" }] };
    const err = await ask().catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(isRetryable(err)).toBe(true);
  });

  it("requires a tool call only where the provider documents how (tool_choice)", async () => {
    body = { choices: [{ message: { role: "assistant", content: "ok" } }] };
    const tools = [{ name: "reply", description: "answer" }];
    const keys = { groq: ["k"], mistral: ["k"], nvidia: ["k"], openrouter: ["k"] };
    const choice = async (id: "groq" | "mistral" | "nvidia" | "openrouter", forceTool: boolean) => {
      await new OpenAICompatProvider({ keys } as unknown as BrainConfig, id).chat(
        [{ role: "user", content: "hi" }],
        tools,
        { model: "m", forceTool },
      );
      return sent.tool_choice;
    };
    expect(await choice("groq", true)).toBe("required");
    expect(await choice("openrouter", true)).toBe("required");
    expect(await choice("mistral", true)).toBe("any");
    expect(await choice("nvidia", true)).toBe("auto");
    expect(await choice("groq", false)).toBe("auto");
  });

  it("still returns a real answer", async () => {
    body = { choices: [{ message: { role: "assistant", content: " Hello. " } }] };
    await expect(ask()).resolves.toEqual({ text: "Hello.", toolCalls: [] });
  });

  it("marks a reply that stopped at the output limit as cut off", async () => {
    body = {
      choices: [{ message: { content: "<!DOCTYPE html><html><bo" }, finish_reason: "length" }],
    };
    await expect(ask()).resolves.toMatchObject({ text: "<!DOCTYPE html><html><bo", cutOff: true });
  });
});

describe("a forced call answered in words (Groq 400 tool_use_failed)", () => {
  const failed = (failed_generation: string) => ({
    error: {
      message: "Tool choice is required, but model did not call a tool",
      type: "invalid_request_error",
      code: "tool_use_failed",
      failed_generation,
    },
  });
  const forced = (forceTool: boolean) =>
    new OpenAICompatProvider({ keys: { groq: ["k"] } } as unknown as BrainConfig, "groq").chat(
      [{ role: "user", content: "capital of France?" }],
      [{ name: "reply", description: "answer" }],
      { model: "m", forceTool },
    );

  it("takes the words as the answer instead of failing over to another model", async () => {
    body = failed("The capital of France is Paris.");
    status = 400;
    try {
      expect(await forced(true)).toEqual({
        text: "The capital of France is Paris.",
        toolCalls: [],
      });
      // unforced, a 400 is still the error it always was
      expect(await forced(false).catch((e) => e)).toBeInstanceOf(ProviderError);
    } finally {
      status = 200;
    }
  });

  it("keeps a malformed call, or any other 400, an error", () => {
    expect(
      wordsInsteadOfCall(JSON.stringify(failed('<function=device_control{"action":"x"}>'))),
    ).toBe("");
    expect(wordsInsteadOfCall(JSON.stringify(failed('{"name":"reply"}')))).toBe("");
    expect(wordsInsteadOfCall(JSON.stringify({ error: { code: "model_not_found" } }))).toBe("");
    expect(wordsInsteadOfCall("not json")).toBe("");
  });
});

describe("OpenAICompatProvider — reasoning effort", () => {
  const groq = { keys: { groq: ["k"] } } as unknown as BrainConfig;
  const effort = async (model: string, opts: Record<string, unknown>) => {
    body = { choices: [{ message: { role: "assistant", content: "ok" } }] };
    status = 200;
    await new OpenAICompatProvider(groq, "groq").chat([{ role: "user", content: "hi" }], [], {
      model,
      ...opts,
    });
    return sent.reasoning_effort;
  };

  it("turns gpt-oss down to low for a chat round's cap, and only gpt-oss", async () => {
    expect(await effort("openai/gpt-oss-120b", { thinking: "low" })).toBe("low");
    expect(await effort("openai/gpt-oss-120b", {})).toBeUndefined();
    // Qwen 3 on Groq documents none|default; a plain llama 400s on the field.
    expect(await effort("qwen/qwen3-32b", { thinking: "low" })).toBeUndefined();
    expect(await effort("llama-3.3-70b-versatile", { thinking: "minimal" })).toBeUndefined();
    // Thinking off (mechanical callers) is unchanged.
    expect(await effort("qwen/qwen3-32b", { disableThinking: true })).toBe("low");
  });
});
