/**
 * Core shared types for the JARVIS TypeScript brain (Android edition).
 *
 * These mirror the shapes the Python backend passes around:
 *  - chat messages (the conversation the model sees),
 *  - tool declarations (the palette advertised to the model),
 *  - action specs (the single internal command shape every tool lowers to),
 *  - tool results (what the dispatcher returns; the spoken reply is built from it).
 *
 * Reference: `reference/python-backend-spec/llm/live_tools.py` and the dicts that
 * `actions/__init__.py:run_action` consumes.
 */

/** A single turn in the conversation the model is given. */
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** For role:"tool" — which tool call this is the result of. */
  toolCallId?: string;
  /** For role:"tool" — function name (Gemini functionResponse needs it). */
  toolName?: string;
  /** For role:"assistant" — tool calls the model requested this turn. */
  toolCalls?: ToolCall[];
  /** For multimodal input — array of base64 JPEG images. */
  images?: string[];
  /** For role:"user" — a document the user attached (a PDF, base64), for providers that
   *  read documents (Gemini). Others refuse the request rather than drop it. */
  docs?: Array<{ mime: string; data: string }>;
  /** For role:"user" — what the chat shows when it isn't what the model got (a routine
   *  run sends its steps but reads "Run bedtime"). Providers never send it. */
  display?: string;
  /** For role:"assistant" in saved history — the calls behind this answer. index.ts
   *  replays them as calls and results; providers never read this field. */
  trace?: ToolTrace[];
  /** Local transcript binding only. Removed by MemoryStore.recentTurns before inference. */
  uiId?: string;
  uiPending?: boolean;
  /** Someone else's words (a WhatsApp contact, a PC relay) or the reply to them: shown in
   *  the chat, never given to a later turn's model or to the memory digest. */
  external?: boolean;
  /** A user turn that ran the saved routine of this name: its content is the routine's
   *  steps, not the user's words, so the memory digest skips it. */
  routine?: string;
}

/** A function/tool call emitted by the model. */
export interface ToolCall {
  id: string;
  name: string;
  /** Parsed arguments object (already JSON-decoded). */
  args: Record<string, unknown>;
  /** A malformed provider payload must reach validation, never become default arguments. */
  argumentError?: string;
  /**
   * Gemini's thought signature: 3.x (and 2.5 while thinking) puts one on the first
   * functionCall part of each step. Within the current turn (everything after the last
   * user message with text, so the later rounds of the same request) Gemini 3 400s on a
   * step whose first call lacks one, and a signature is only valid for the model that made
   * it: `gemini.ts` echoes it on the same part to that model, and sends Google's bypass
   * value instead for a call another model made (`model`). Saved history keeps none.
   */
  thoughtSignature?: string;
  /** The model that made this call (the route's model id), set by the provider that
   *  parsed it: Gemini's body builder needs to know whose thought signature it holds. */
  model?: string;
}

/**
 * One entry in the tool palette advertised to the model. Provider-neutral: the
 * Gemini `functionDeclarations` shape and the OpenAI/Groq `tools` shape are both
 * derived from this (see registry.ts), exactly as `live_tools.py` does.
 */
export interface ToolDeclaration {
  name: string;
  description: string;
  /** JSON-Schema-ish parameter object; types are lower-case ("string"/"integer"…). */
  parameters?: {
    type: "object";
    properties: Record<string, ToolParam>;
    required?: string[];
  };
}

export interface ToolAvailability {
  state: "available" | "permission_required" | "unavailable";
  /** In the user's words: a refused call quotes it. What the model does about it
   *  (request_tool_access) is said where the model reads it (registry.ts, dispatch.ts). */
  reason?: string;
}

export interface ToolParam {
  type: "string" | "integer" | "number" | "boolean" | "array";
  description: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  /** An `array`'s element type (lists of strings: `list()` in definitions/define.ts),
   *  optionally from a fixed set. */
  items?: { type: "string"; enum?: string[] };
  maxItems?: number;
}

/**
 * The single internal command shape. EVERY tool call — whether it arrived as a
 * native function call or a text `[ACTION]` tag — is lowered to one of these, then
 * handed to the dispatcher. Mirrors the `{"type": ..., ...}` dicts in
 * `live_tools.py:_SPEC` that feed `actions.run_action`.
 */
export interface ActionSpec {
  type: string;
  [key: string]: unknown;
}

/** What a dispatched action returns. The spoken reply is built from `summary`. */
/** One call a past turn made, kept with its answer (ChatMessage.trace). */
export interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
}

export interface ToolResult {
  /** The call that produced this result (loop.ts), for the saved conversation trace. */
  call?: { name: string; args: Record<string, unknown> };
  /** Validated, provider-neutral handover; never inferred from assistant prose. */
  result?: import("./results").AgentResult;
  ok: boolean;
  /** Short, user-facing outcome — the model speaks/relays this, not the raw data. A reply
   *  composed from results (partialReply) quotes it word for word, so it is never an
   *  instruction to the model: that goes in `note`. */
  summary: string;
  /** For the model only: what to do next ("Call request_tool_access…"). Given to the model
   *  beside the result; never shown, spoken or quoted in a reply. */
  note?: string;
  /** Structured payload for the HUD (chart/table/image path/etc.), if any. */
  data?: unknown;
  /** Base64 JPEG images returned by the tool (e.g., screenshots). */
  images?: string[];
  /** True when the action needs the user's on-screen approval before running. */
  needsApproval?: boolean;
  error?: string;
  /** Opaque reference for checking a timed-out native call without executing it again. */
  nativeOutcomeId?: string;
  /** In-memory composition for reconciling compound actions; never serialized to a model or journal. */
  reconcileOutcome?: () => Promise<ToolResult>;
  /** What only the side that ran it knows, for the scorecard (proof.ts): codes and names,
   *  never words off a screen. Set by a phone task. */
  proof?: { app?: string; route?: string; cause?: string; code?: string };
  /** Native readback, or an explicit admission that only an intent was accepted. */
  verification?: {
    status: "verified" | "unverified";
    method: string;
    expected?: Record<string, unknown>;
    observed?: Record<string, unknown>;
  };
}

/** Provider tier — decides which place/web tools are offered (registry.ts). */
export type ProviderTier = "vertex" | "gemini" | "groq" | "local";

/** Live capability flags, resolved per tier (mirrors `live_tools._capabilities`). */
export interface Capabilities {
  placesOk: boolean;
  webOk: boolean;
}
