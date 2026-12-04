/**
 * The conversation as the turn loop and the model must see it: the objective a turn
 * checks, the calls saved with an answer, and history with those calls replayed.
 *
 * The decisions are Rust: `core/src/language/conversation.rs`. `withToolTrace` stays
 * here: it reshapes the whole stored history every turn, and a bridge round trip would
 * ship all of it both ways (and drop fields the Rust message type doesn't declare).
 */

import { coreCall } from "./core";
import type { ChatMessage, ToolDeclaration, ToolResult, ToolTrace } from "./types";

/** Resolve only an acknowledgment of setup that prevented execution. This changes
 *  the objective checked by the normal loop; it never dispatches or grants access. */
export function conversationObjective(messages: ChatMessage[]): string {
  // Only the words matter: images and documents stay out of the call.
  const turns = messages.map(({ role, content }) => ({ role, content }));
  return coreCall("language.conversation_objective", turns);
}

/** The calls behind an answer, to save with it: the last `keep` (six for a chat turn, the
 *  longest chain, whose reply quotes up to six results; every step of a direct chain), each
 *  result clipped. A single direct command keeps its one call either way. */
export function traceOf(results: ToolResult[], keep = 6): ToolTrace[] | undefined {
  const outcomes = results.map(({ call, ok, summary }) => ({ call, ok, summary }));
  return coreCall<ToolTrace[] | null>("language.trace_of", outcomes, keep) ?? undefined;
}

/**
 * History as the model must see it: an answer that came from a tool follows that call
 * and its result. Saved as text alone, "torch off" → "Flashlight off." read as a plain
 * answer, and the model copied it with no call (live 2026-11-29, torch left on). Only
 * calls to tools offered this turn are replayed; earlier turns' calls carry no thought
 * signature, which Gemini checks only within the current turn. A trace is replayed only
 * right after a user message: Gemini 400s on a function call that follows anything else
 * ("function call turn comes immediately after a user turn"), and the 12-turn window can
 * open on an answer, or put two answers in a row once pending and external turns are
 * left out (`MemoryStore.recentTurns`). Such an answer keeps its words alone.
 */
export function withToolTrace(history: ChatMessage[], offered: ToolDeclaration[]): ChatMessage[] {
  const names = new Set(offered.map((t) => t.name));
  return history.flatMap((message, i): ChatMessage[] => {
    const { trace, ...plain } = message;
    const replayed =
      message.role === "assistant" && history[i - 1]?.role === "user"
        ? (trace ?? []).filter((t) => names.has(t.name))
        : [];
    if (!replayed.length) return [plain];
    const calls = replayed.map((t, j) => ({ id: `h${i}_${j}`, name: t.name, args: t.args }));
    return [
      { role: "assistant", content: "", toolCalls: calls },
      ...replayed.map((t, j) => ({
        role: "tool" as const,
        toolCallId: calls[j]!.id,
        toolName: t.name,
        content: JSON.stringify({ ok: t.ok, summary: t.summary }),
      })),
      plain,
    ];
  });
}
