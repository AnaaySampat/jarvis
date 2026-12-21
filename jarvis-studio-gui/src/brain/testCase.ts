/**
 * "Save as a test case" on a failed task (Tasks): the turn behind it as a replay fixture
 * (`replay/fixtures.json`), with everything private taken out by the core
 * (`proof.scrub_case`, which builds a new case instead of cutting words from this one).
 *
 * The turns themselves are in memory only, the last few that didn't finish, and go when
 * JARVIS closes: they hold message bodies. Nothing leaves here but the scrubbed case.
 */
import { coreCall } from "./core";
import { listContactChoices } from "./memory/contactChoices";
import type { ChatMessage, ToolCall, ToolDeclaration, ToolResult } from "./types";

/** One reply of the model's, as it came. */
export interface Said {
  text: string;
  toolCalls: Array<Pick<ToolCall, "name" | "args">>;
}
export interface TestCase {
  case: Record<string, unknown>;
  /** How many places held each kind of private thing. */
  removed: { names: number; numbers: number; links: number; words: number };
  /** False when what is left wouldn't replay; `why` says what is missing. */
  ok: boolean;
  why: string;
}

const KEPT = 10;
const turns = new Map<string, Record<string, unknown>>();

/** A turn that ended without finishing. `id` is its workflow's. */
export function keepTurn(
  id: string,
  messages: ChatMessage[],
  palette: ToolDeclaration[],
  model: Said[],
  results: ToolResult[],
): void {
  if (!model.some((step) => step.toolCalls.length)) return;
  const asked = messages.map((m) => m.role).lastIndexOf("user");
  const offered = new Set(palette.map((t) => t.name));
  turns.delete(id);
  turns.set(id, {
    context: {
      pcPaired: offered.has("wake_pc"),
      pcOnline: offered.has("pc_task"),
      tvPaired: offered.has("tv_control"),
      webSearch: offered.has("web_search"),
    },
    history: messages.slice(0, Math.max(0, asked)).map(({ role, content }) => ({ role, content })),
    user: messages[asked]?.content ?? "",
    model,
    results: results.map(({ ok, summary, error, data, verification }) => ({
      ok,
      summary,
      error,
      data: flags(data),
      verification: verification && { status: verification.status },
    })),
  });
  for (const old of turns.keys()) {
    if (turns.size <= KEPT) break;
    turns.delete(old);
  }
}

/** The two facts of a result's data a replay needs. The rest can be a whole photo. */
function flags(data: unknown): Record<string, unknown> | undefined {
  const d = data as { acted?: unknown; sent?: unknown } | null | undefined;
  return d && typeof d === "object" ? { acted: d.acted, sent: d.sent } : undefined;
}

export const canSaveCase = (id: string | undefined): boolean => !!id && turns.has(id);

/** The scrubbed case, or null when there is none to make. */
export function testCase(id: string): TestCase | null {
  const turn = turns.get(id);
  if (!turn) return null;
  try {
    // Only for the count of names taken out: no name can get into the case either way.
    const names = listContactChoices().flatMap((c) => [c.key, c.name]);
    for (const step of turn.model as Said[])
      for (const { args } of step.toolCalls)
        for (const who of [args?.to, args?.from]) if (typeof who === "string") names.push(who);
    return coreCall<TestCase>("proof.scrub_case", turn, names);
  } catch {
    return null;
  }
}
