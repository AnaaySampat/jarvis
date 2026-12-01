/**
 * The conversation as the turn loop and the model must see it: the objective a turn
 * checks, the calls saved with an answer, and history with those calls replayed.
 *
 * The logic is Rust: `core/src/language/conversation.rs`. This module is its typed face.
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

/** The calls behind an answer, to save with it: the last three, each result clipped. */
export function traceOf(results: ToolResult[]): ToolTrace[] | undefined {
  const outcomes = results.map(({ call, ok, summary }) => ({ call, ok, summary }));
  return coreCall<ToolTrace[] | null>("language.trace_of", outcomes) ?? undefined;
}

/**
 * History as the model must see it: an answer that came from a tool follows that call
 * and its result. Saved as text alone, "torch off" → "Flashlight off." read as a plain
 * answer, and the model copied it with no call (live 2026-11-29, torch left on). Only
 * calls to tools offered this turn are replayed; earlier turns' calls carry no thought
 * signature, which Gemini checks only within the current turn.
 */
export function withToolTrace(history: ChatMessage[], offered: ToolDeclaration[]): ChatMessage[] {
  return coreCall(
    "language.with_tool_trace",
    history,
    offered.map((t) => t.name),
  );
}
