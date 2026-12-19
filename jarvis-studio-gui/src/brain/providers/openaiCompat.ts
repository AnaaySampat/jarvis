/**
 * OpenAI-compatible providers — Groq, OpenRouter, Mistral and NVIDIA NIM share one
 * chat-completions wire shape, so they share this one class, parameterised by preset.
 *
 * Why more than Groq: the user runs on free tiers only, and every free tier has a
 * small per-minute and per-day ceiling. Pooling several providers' free quota — each
 * behind the same quota.ts pacing — is the only zero-cost way to more headroom.
 * Their model ids are DISCOVERED (providers/catalog.ts), never pinned: OpenRouter's
 * free catalog in particular turns over within weeks.
 */

import type { BrainConfig } from "../config";
import type { ChatMessage, ToolCall, ToolDeclaration } from "../types";
import { parseToolArguments } from "../tools/validation";
import { toOpenAITools } from "../tools/registry";
import { platformFetch } from "../tools/httpClient";
import { GROQ_DEFAULT } from "../resolveConfig";
import { ProviderError, retryAfterMsFrom } from "../errorClass";
import * as quota from "../quota";
import { coreCall } from "../core";
import type { ChatOpts, LLMProvider, LLMReply, ProviderWire } from "./index";

export interface CompatPreset {
  label: string;
  chatUrl: string;
  modelsUrl: string;
  /** Groq takes `max_completion_tokens`; Mistral, OpenRouter and NVIDIA take `max_tokens`. */
  maxTokensField: "max_completion_tokens" | "max_tokens";
  /** Groq accepts `reasoning_effort` on gpt-oss and Qwen 3; elsewhere it is left out. */
  reasoningEffort?: boolean;
  /** The documented tool_choice that requires a call (ChatOpts.forceTool). Checked
   *  2026-11-29: Groq and OpenRouter "required", Mistral "any"; NVIDIA NIM documents
   *  none, so it stays on auto. */
  forceChoice?: "required" | "any";
  /** Takes system messages after the conversation has begun, where turnContext puts a
   *  request's own note so the palette, prompt and history stay a cacheable prefix.
   *  Without it every system message is folded into the leading one, the only place every
   *  model's chat template is sure to accept one. Groq: its prompt cache reuses the prefix. */
  lateSystem?: boolean;
  /** Takes only tool-call ids of exactly nine letters and digits (`^[a-zA-Z0-9]{9}$`):
   *  Mistral 400s on any other, and a request carries others' ids (`gemini-3`, Groq's
   *  `call_…`, a replayed history call's `h1_0`). `toOpenAIMessages` renames them. */
  nineCharCallIds?: boolean;
}

export const OPENAI_COMPAT = {
  groq: {
    label: "Groq",
    chatUrl: "https://api.groq.com/openai/v1/chat/completions",
    modelsUrl: "https://api.groq.com/openai/v1/models",
    maxTokensField: "max_completion_tokens",
    reasoningEffort: true,
    forceChoice: "required",
    lateSystem: true,
  },
  openrouter: {
    label: "OpenRouter",
    chatUrl: "https://openrouter.ai/api/v1/chat/completions",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    maxTokensField: "max_tokens",
    forceChoice: "required",
  },
  mistral: {
    label: "Mistral",
    chatUrl: "https://api.mistral.ai/v1/chat/completions",
    modelsUrl: "https://api.mistral.ai/v1/models",
    maxTokensField: "max_tokens",
    forceChoice: "any",
    nineCharCallIds: true,
  },
  nvidia: {
    label: "NVIDIA NIM",
    chatUrl: "https://integrate.api.nvidia.com/v1/chat/completions",
    modelsUrl: "https://integrate.api.nvidia.com/v1/models",
    maxTokensField: "max_tokens",
  },
} satisfies Record<string, CompatPreset>;

export type CompatId = keyof typeof OPENAI_COMPAT;

/** The pooled free providers, in the order the ladder tries them after Gemini/Groq.
 *  Mistral last: its free tier trains on what it's sent. */
export const EXTRA_PROVIDERS = ["openrouter", "nvidia", "mistral"] as const;
export type ExtraProviderId = (typeof EXTRA_PROVIDERS)[number];

export function isCompatProvider(id: string): id is CompatId {
  return Object.prototype.hasOwnProperty.call(OPENAI_COMPAT, id);
}

/** Numbers this process's calls that came back without an id. */
let callSeq = 0;

export class OpenAICompatProvider implements LLMProvider {
  readonly name: CompatId;
  private readonly preset: CompatPreset;
  constructor(
    private cfg: BrainConfig,
    id: CompatId = "groq",
  ) {
    this.name = id;
    this.preset = OPENAI_COMPAT[id];
  }

  private key(keyIndex: number): string {
    const key = this.cfg.keys[this.name]?.[keyIndex];
    if (!key) throw new Error(`${this.preset.label} API key missing`);
    return key;
  }

  /** Only Groq has a sensible default to swap a Gemini id for; the pooled providers'
   *  routes always carry a discovered model id of their own. */
  private model(requested: string): string {
    return this.name === "groq" && /^(gemini|gemma)/i.test(requested) ? GROQ_DEFAULT : requested;
  }

  /** The origin chat() posts to. */
  origin(): string {
    return new URL(this.preset.chatUrl).origin;
  }

  /** Where and how the native phone operator should POST for this route. */
  async wire(route: { model: string; keyIndex: number }): Promise<ProviderWire> {
    const model = this.model(route.model);
    return {
      url: this.preset.chatUrl,
      headers: { Authorization: `Bearer ${this.key(route.keyIndex)}` },
      model,
      format: "openai",
      maxTokensField: this.preset.maxTokensField,
      // The native operator turns thinking down as far as the model goes: "none" on Qwen 3,
      // "low" on gpt-oss (Rust decides; it used to send "low" to Qwen 3, which takes none|default).
      ...withReasoningEffort(this.preset, model),
    };
  }

  async chat(
    messages: ChatMessage[],
    tools: ToolDeclaration[],
    opts?: ChatOpts,
  ): Promise<LLMReply> {
    if (messages.some((message) => message.images?.length || message.docs?.length))
      throw new Error(
        "This provider client cannot send images or PDFs. Choose a Gemini or Vertex AI route.",
      );
    const keyIndex = opts?.keyIndex ?? 0;
    const key = this.key(keyIndex);
    const model = this.model(opts?.model ?? this.cfg.model);

    const body = {
      model,
      messages: toOpenAIMessages(
        this.preset.lateSystem ? messages : leadingSystem(messages),
        this.preset.nineCharCallIds,
      ),
      ...(tools.length
        ? {
            tools: toOpenAITools(tools),
            tool_choice: (opts?.forceTool && this.preset.forceChoice) || "auto",
          }
        : {}),
      // Cap generation for mechanical callers. Turn reasoning down too (for them, and
      // for a chat round's cap), but ONLY where the field is accepted — a plain llama
      // 400s on an unknown param.
      ...(opts?.maxOutputTokens ? { [this.preset.maxTokensField]: opts.maxOutputTokens } : {}),
      ...chatReasoningEffort(this.preset, model, opts),
    };

    const res = await platformFetch(opts?.timeoutMs)(this.preset.chatUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: opts?.signal,
    });

    // Groq (and others that send x-ratelimit-* headers) report remaining quota on
    // EVERY response, 200 included — that's what lets the next turn skip a spent
    // route instead of spending a 429 to rediscover it.
    const route: quota.Route = { provider: this.name, model, keyIndex };
    quota.noteResponse(route, res.status, res.headers);

    if (!res.ok) {
      const detail = await res.text();
      const said = opts?.forceTool && res.status === 400 ? wordsInsteadOfCall(detail) : "";
      if (said) {
        quota.onSuccess(route);
        return { text: said, toolCalls: [] };
      }
      throw new ProviderError(`${this.preset.label} ${res.status}`, {
        status: res.status,
        retryAfterMs: retryAfterMsFrom(res.headers, detail),
        // Long enough for errorClass.limitWindow to see which quota window hit.
        detail: detail.slice(0, 2_000),
      });
    }
    const json = (await res.json()) as {
      choices?: Array<{
        finish_reason?: string;
        message?: {
          content?: string | null;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
    } | null;
    const msg = json?.choices?.[0]?.message ?? {};
    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((tc) => ({
      // An empty id is no id. Numbered per process, not per reply: every round's own
      // `mistral-0` collided once a request's rounds were replayed together.
      id: tc.id || `${this.name}-${callSeq++}`,
      name: tc.function?.name ?? "",
      ...parseToolArguments(tc.function?.arguments),
      model,
    }));
    const text = (msg.content ?? "").trim();
    // A 200 with nothing in it is a failed call, not an answer: OpenRouter's free
    // nemotron did this 3× in a row on 2026-09-23 and the reply would have been
    // blank. As a 5xx the ladder benches the route briefly and tries the next one.
    if (!text && !toolCalls.length) {
      throw new ProviderError(`${this.preset.label} returned an empty reply`, {
        status: 502,
        detail: JSON.stringify(json ?? null).slice(0, 2_000),
      });
    }
    // The call written out as the answer: nothing ran, and the markup would be spoken. A 400
    // like Groq's own `tool_use_failed`: the ladder asks the next model and benches nothing.
    // Without the model's words: a 400's detail also decides "no tool support" for good.
    if (!toolCalls.length && tools.length && writtenCall(text, tools)) {
      throw new ProviderError(`${this.preset.label} wrote its tool call out as text`, {
        status: 400,
        detail: '{"error":{"code":"tool_use_failed","message":"The call came back as text"}}',
      });
    }
    quota.onSuccess(route);
    const cutOff = json?.choices?.[0]?.finish_reason === "length";
    return { text, toolCalls, ...(cutOff ? { cutOff } : {}) };
  }
}

/**
 * A forced call (tool_choice "required") that the model answered in words: Groq returns
 * 400 `tool_use_failed` with those words in `failed_generation` (Groq community reports,
 * 2025; not in its API reference). That text is the answer, so it is returned as a
 * free-text reply, which the loop checks like any unforced one. The ladder used to throw
 * it away and ask the next model, then the next: a plain question cost several calls.
 * A malformed call (`<function=…>`, raw JSON) stays an error.
 */
export function wordsInsteadOfCall(detail: string): string {
  return coreCall("providers.words_instead_of_call", detail);
}

/**
 * A 200 whose whole answer is a tool call written out (`<tool_call>{…}`, `<function=…>`,
 * gpt-oss's raw tokens, or JSON naming a tool on offer) instead of made. JSON, code and
 * `[CHART]` blocks the user asked for aren't. Rust: `openai::written_call`.
 */
function writtenCall(text: string, tools: ToolDeclaration[]): boolean {
  return coreCall(
    "providers.written_call",
    text,
    tools.map((tool) => tool.name),
  );
}

/** `reasoningEffort` for the native operator's wire: the value that turns this model's
 *  thinking down furthest, where the provider takes the field (Groq: "none" on Qwen 3,
 *  "low" on gpt-oss; a plain llama 400s on it). Rust: `openai::reasoning_effort`. */
function withReasoningEffort(preset: CompatPreset, model: string): { reasoningEffort?: string } {
  const effort = coreCall<string | null>("providers.openai_reasoning_effort", preset, model);
  return effort ? { reasoningEffort: effort } : {};
}

/** `reasoning_effort` for one chat call, as a body fragment: thinking off (mechanical
 *  callers) or a chat round's cap (gpt-oss, and Qwen 3 where documented). Rust:
 *  `openai::chat_reasoning_effort`. */
function chatReasoningEffort(
  preset: CompatPreset,
  model: string,
  opts?: ChatOpts,
): { reasoning_effort?: string } {
  if (!opts?.disableThinking && !opts?.thinking) return {};
  const knobs = { disableThinking: opts.disableThinking, thinking: opts.thinking };
  const effort = coreCall<string | null>(
    "providers.openai_chat_reasoning_effort",
    preset,
    model,
    knobs,
  );
  return effort ? { reasoning_effort: effort } : {};
}

/** Every system message folded, in order, into one leading system message: for a preset
 *  without `lateSystem`. Exported for tests. */
export function leadingSystem(messages: ChatMessage[]): ChatMessage[] {
  const system = messages.filter((m) => m.role === "system");
  if (system.length < 2 && (system.length === 0 || messages[0]?.role === "system")) return messages;
  return [
    { role: "system", content: system.map((m) => m.content).join("\n\n") },
    ...messages.filter((m) => m.role !== "system"),
  ];
}

/** The messages in the chat-completions shape. With `nineCharCallIds` (Mistral) every
 *  call id is renamed `call00000`, `call00001`, … in order of appearance: the same name for
 *  a call and its result, a new one for each call (so a repeated id can't pair a result
 *  with the wrong call), and the same names each time the conversation is sent. Exported
 *  for tests. */
export function toOpenAIMessages(messages: ChatMessage[], nineCharCallIds = false) {
  const renamed = new Map<string, string>();
  let next = 0;
  const fresh = (id: string): string => {
    if (!nineCharCallIds) return id;
    const short = `call${String(next++).padStart(5, "0")}`;
    renamed.set(id, short);
    return short;
  };
  const resultId = (id: string): string => renamed.get(id) ?? fresh(id);
  const out: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    if (m.role === "system") {
      out.push({ role: "system", content: m.content });
      continue;
    }
    if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: resultId(m.toolCallId || "call_0"),
        content: m.content,
      });
      continue;
    }
    if (m.role === "assistant" && m.toolCalls?.length) {
      out.push({
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc, i) => ({
          id: fresh(tc.id || `call_${i}`),
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
        })),
      });
      continue;
    }
    out.push({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content,
    });
  }
  return out;
}
