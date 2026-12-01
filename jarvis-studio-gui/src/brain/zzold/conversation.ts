import type { ChatMessage, ToolDeclaration, ToolResult, ToolTrace } from "../types";

const SETUP_ACK =
  /^(?:done|enabled|fixed|it(?:['’]s| is) (?:on|enabled|done)|(?:the )?(?:accessibility|permission|access)(?: is)? (?:done|enabled|on)|i (?:have )?enabled (?:accessibility|permission|access))[.!\s]*$/i;
const SETUP = /\b(?:accessibility|permissions?|folder access|notification access)\b/i;
const NOT_STARTED =
  /\b(?:not run|no actions?|haven['’]?t done anything|didn['’]?t (?:run|do|start)|couldn['’]?t (?:start|control)|request_tool_access)\b/i;
const UNCERTAIN =
  /\b(?:may|might|could) (?:already )?have\b|\b(?:unknown outcome|outcome (?:(?:is|remains) )?unknown|check (?:the )?(?:screen|phone) before|already (?:sent|saved|executed|completed))\b/i;

/** Resolve only an acknowledgment of setup that prevented execution. This changes
 *  the objective checked by the normal loop; it never dispatches or grants access. */
export function conversationObjective(messages: ChatMessage[]): string {
  let userIndex = messages.length - 1;
  while (userIndex >= 0 && messages[userIndex].role !== "user") userIndex--;
  if (userIndex < 0) return "";
  const current = messages[userIndex].content;
  if (!SETUP_ACK.test(current.trim())) return current;
  const earlier = messages.slice(0, userIndex);
  let replyIndex = earlier.length - 1;
  while (replyIndex >= 0 && earlier[replyIndex].role !== "assistant") replyIndex--;
  if (replyIndex < 0) return current;
  const reply = earlier[replyIndex].content;
  if (!SETUP.test(reply) || !NOT_STARTED.test(reply) || UNCERTAIN.test(reply)) return current;
  return conversationObjective(earlier.slice(0, replyIndex)) || current;
}

/** A long argument (make_artifact's brief can carry pages of the conversation) is resent with
 *  every later request: keep its start. */
const clipArgs = (args: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(args).map(([k, v]) => [
      k,
      typeof v === "string" && v.length > 400 ? `${v.slice(0, 399)}…` : v,
    ]),
  );

/** The calls behind an answer, to save with it: the last three, each result clipped. */
export function traceOf(results: ToolResult[]): ToolTrace[] | undefined {
  const trace = results
    .filter((r) => r.call)
    .slice(-3)
    .map((r) => ({
      name: r.call!.name,
      args: clipArgs(r.call!.args),
      ok: r.ok,
      summary: r.summary.length > 200 ? `${r.summary.slice(0, 199)}…` : r.summary,
    }));
  return trace.length ? trace : undefined;
}

/**
 * History as the model must see it: an answer that came from a tool follows that call
 * and its result. Saved as text alone, "torch off" → "Flashlight off." read as a plain
 * answer, and the model copied it with no call (live 2026-11-29, torch left on). Only
 * calls to tools offered this turn are replayed; earlier turns' calls carry no thought
 * signature, which Gemini checks only within the current turn.
 */
export function withToolTrace(history: ChatMessage[], offered: ToolDeclaration[]): ChatMessage[] {
  const names = new Set(offered.map((t) => t.name));
  return history.flatMap((message, i): ChatMessage[] => {
    const { trace, ...plain } = message;
    const replayed =
      message.role === "assistant" ? (trace ?? []).filter((t) => names.has(t.name)) : [];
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
