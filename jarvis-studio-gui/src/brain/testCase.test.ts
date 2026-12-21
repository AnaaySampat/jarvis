/** A failed turn, kept, scrubbed by the core and played back through the real turn loop. */
import { beforeEach, expect, it, vi } from "vitest";
import type { KV } from "./memory/store";
import type { LLMReply } from "./providers";
import type { ToolResult } from "./types";

const replies: LLMReply[] = [];
vi.mock("./ask", () => ({
  chatOverLadder: async () => replies.shift() ?? { text: "Sorry.", toolCalls: [] },
}));
const ran: Array<Record<string, unknown>> = [];
const results: ToolResult[] = [];
vi.mock("./tools/dispatch", () => ({
  dispatch: async (spec: Record<string, unknown>) => {
    ran.push(spec);
    return results.shift() ?? { ok: true, summary: "Done." };
  },
}));

import { runTurn } from "./loop";
import type { DispatchDeps } from "./tools/dispatch";
import { toolPalette } from "./tools/registry";
import { canSaveCase, testCase } from "./testCase";
import { WorkflowJournal } from "./workflow";
import type { ChatMessage } from "./types";

const cfg = { tier: "groq" as const, model: "x", keys: {}, pinnedLocation: "" };
const full = toolPalette(cfg, { pcPaired: true, pcOnline: false });

beforeEach(() => {
  replies.length = ran.length = results.length = 0;
});

async function turn(messages: ChatMessage[], model: LLMReply[], outcomes: ToolResult[]) {
  replies.push(...model);
  results.push(...outcomes);
  const kept = new Map<string, string>();
  const journal = new WorkflowJournal({
    get: (k) => kept.get(k) ?? null,
    set: (k, v) => void kept.set(k, v),
  } as KV);
  const deps = {
    config: cfg,
    journal,
    verifyCompletion: async () => ({ status: "failed", completed: [], remaining: ["It"] }),
  } as unknown as DispatchDeps;
  await runTurn(messages, full, deps, undefined, full);
  return journal.list()[0]!.id;
}
const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, args });

it("keeps a failed turn, and what it saves replays without a private word in it", async () => {
  const id = await turn(
    [
      { role: "user", content: "what's Priya's number" },
      { role: "assistant", content: "It's 98765 43210." },
      { role: "user", content: "tell Priya the code is 4471" },
    ],
    [
      {
        text: "",
        toolCalls: [
          call("a", "send_message", { to: "Priya", text: "The code is 4471", app: "whatsapp" }),
        ],
      },
      { text: "I couldn't reach Priya.", toolCalls: [] },
    ],
    [{ ok: false, summary: "WhatsApp wouldn't open for Priya.", error: "no_app" }],
  );
  expect(ran).toHaveLength(1);
  expect(canSaveCase(id)).toBe(true);
  const saved = testCase(id)!;
  expect(saved).toMatchObject({ ok: true, why: "" });
  expect(saved.removed.names).toBeGreaterThan(0);
  expect(JSON.stringify(saved)).not.toMatch(/priya|4471|98765|WhatsApp wouldn't/i);

  const again = saved.case as {
    context: object;
    user: string;
    history: ChatMessage[];
    model: LLMReply[];
    results: ToolResult[];
    expect: { dispatched: number };
  };
  expect(again.context).toMatchObject({ pcPaired: true, pcOnline: false, tvPaired: false });
  ran.length = 0;
  await turn(
    [...again.history, { role: "user", content: again.user }],
    again.model.map((m, i) => ({
      text: m.text ?? "",
      toolCalls: m.toolCalls.map((c, j) => ({ ...c, id: `${i}_${j}` })),
    })),
    again.results,
  );
  expect(ran).toHaveLength(again.expect.dispatched);
  expect(ran[0]).toMatchObject({ type: "message", to: "Person A" });
});

it("offers nothing for a turn that ran no tool, or one it never saw", async () => {
  await turn([{ role: "user", content: "hello" }], [{ text: "Hi.", toolCalls: [] }], []);
  expect(canSaveCase("nope")).toBe(false);
  expect(canSaveCase(undefined)).toBe(false);
  expect(testCase("nope")).toBeNull();
});
