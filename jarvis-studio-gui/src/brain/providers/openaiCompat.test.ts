import { describe, it, expect, vi } from "vitest";

let body: unknown = null;
let sent: Record<string, unknown> = {};
vi.mock("../tools/httpClient", () => ({
  platformFetch: () => async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body) as Record<string, unknown>;
    return new Response(JSON.stringify(body), { status: 200 });
  },
}));

import { OpenAICompatProvider } from "./openaiCompat";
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
});
