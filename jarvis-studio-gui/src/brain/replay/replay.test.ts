/**
 * Replay tests: recorded (or live-observed) model replies, played back through the
 * REAL turn loop, palette, tool lowering and guards — only the model and the dispatcher
 * are scripted. A change that would have mishandled what a model actually said fails
 * here. Each fixture (fixtures.json) is one turn: the user's words, the model's replies
 * in order, what each dispatched action returns, and what must happen. A fixture whose
 * model calls a tool the palette no longer has fails too: the model would be calling
 * something that's gone. `npm run test:live` (replay.live.test.ts) asks a real model
 * the same questions instead.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LLMReply } from "../providers";
import type { ChatMessage, ToolDeclaration, ToolResult } from "../types";
import fixtures from "./fixtures.json";

const replies: LLMReply[] = [];
const palettes: string[][] = [];
vi.mock("../ask", () => ({
  chatOverLadder: async (_convo: unknown, tools?: ToolDeclaration[]) => {
    palettes.push((tools ?? []).map((t) => t.name));
    return replies.shift() ?? { text: "(the fixture ran out of model replies)", toolCalls: [] };
  },
}));
const specs: Array<Record<string, unknown>> = [];
const results: ToolResult[] = [];
vi.mock("../tools/dispatch", () => ({
  dispatch: async (spec: Record<string, unknown>) => {
    specs.push(spec);
    return results.shift() ?? { ok: true, summary: "Done." };
  },
}));

import { runTurn } from "../loop";
import type { DispatchDeps } from "../tools/dispatch";
import { groupsFor, LOAD_TOOLS, REPLY, toolPalette, turnPalette } from "../tools/registry";
import { scoreSelection, selectionReport, type SelectionScore } from "./evaluation";
const selectionScores: SelectionScore[] = [];
afterAll(() => {
  console.info(
    "Recorded first-reply selection evaluation (scripted replay, not live model accuracy):",
    selectionReport(selectionScores),
  );
});

export interface Fixture {
  name: string;
  source: string;
  /** What this install has: a paired PC (and whether it's connected; left out, it is),
   *  a TV, and a web-search key (web_search is offered only with one). */
  context: { pcPaired?: boolean; pcOnline?: boolean; tvPaired?: boolean; webSearch?: boolean };
  /** Earlier turns of the conversation, when the request leans on them ("resume"). */
  history?: ChatMessage[];
  user: string;
  model: Array<{
    text?: string;
    toolCalls?: Array<{ name: string; args?: Record<string, unknown> }>;
  }>;
  results?: ToolResult[];
  expect: {
    specs: Array<Record<string, unknown>>;
    reply?: string;
    offered?: string[];
    /** Tools this turn must not have been offered at all. */
    notOffered?: string[];
    dispatched?: number;
  };
  live?: { firstTool: string; firstArgs?: Record<string, unknown> };
}

const baseCfg = { tier: "groq" as const, model: "x", keys: {}, pinnedLocation: "" };
let cfg: typeof baseCfg & { keys: { tavily?: string[] } } = baseCfg;

beforeEach(() => {
  replies.length = 0;
  palettes.length = 0;
  specs.length = 0;
  results.length = 0;
});

describe("replayed model turns", () => {
  for (const f of fixtures as Fixture[]) {
    it(f.name, async () => {
      cfg = f.context.webSearch ? { ...baseCfg, keys: { tavily: ["replay"] } } : baseCfg;
      const full = toolPalette(cfg, f.context);
      if (f.live)
        selectionScores.push(
          scoreSelection(
            {
              text: f.model[0]?.text ?? "",
              toolCalls: (f.model[0]?.toolCalls ?? []).map((c, i) => ({
                id: String(i),
                name: c.name,
                args: c.args ?? {},
              })),
            },
            f.live,
            turnPalette(full, groupsFor(f.user)),
          ),
        );
      const names = new Set([...full.map((t) => t.name), LOAD_TOOLS, REPLY]);
      for (const step of f.model) {
        for (const c of step.toolCalls ?? [])
          expect(names, `${c.name} no longer exists`).toContain(c.name);
      }
      replies.push(
        ...f.model.map((step, i) => ({
          text: step.text ?? "",
          toolCalls: (step.toolCalls ?? []).map((c, j) => ({
            id: `c${i}_${j}`,
            name: c.name,
            args: c.args ?? {},
          })),
        })),
      );
      results.push(...(f.results ?? []));
      const out = await runTurn(
        [...(f.history ?? []), { role: "user", content: f.user }],
        turnPalette(full, groupsFor(f.user)),
        {
          config: cfg,
          verifyCompletion: async () => ({
            status: "succeeded",
            completed: ["Scripted fixture objective"],
            remaining: [],
          }),
        } as unknown as DispatchDeps,
        undefined,
        full,
      );
      expect(replies, "every scripted model reply was asked for").toHaveLength(0);
      expect(specs.length, "actions dispatched").toBe(f.expect.dispatched ?? f.expect.specs.length);
      f.expect.specs.forEach((want, i) => expect(specs[i]).toMatchObject(want));
      if (f.expect.reply) expect(out.reply).toMatch(new RegExp(f.expect.reply, "i"));
      if (f.expect.offered) expect(palettes[0]).toEqual(expect.arrayContaining(f.expect.offered));
      for (const name of f.expect.notOffered ?? []) {
        expect(palettes[0], `${name} was offered`).not.toContain(name);
        expect(
          full.map((t) => t.name),
          `${name} could be loaded`,
        ).not.toContain(name);
      }
    });
  }
});
