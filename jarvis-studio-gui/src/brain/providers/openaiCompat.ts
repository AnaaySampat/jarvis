/**
 * OpenAI-compatible providers — Groq, OpenRouter, Mistral and NVIDIA NIM share one
 * chat-completions wire shape, so they share this one class, parameterised by preset.
 *
 * Why more than Groq: the user runs on free tiers only, and every free tier has a
 * small per-minute and per-day ceiling. Pooling several providers' free quota — each
 * behind the same quota.ts pacing — is the only zero-cost way to more headroom.
 * Their model ids are DISCOVERED (providers/catalog.ts), never pinned: OpenRouter's
 * free catalog in particular turns over within weeks.
 *
 * The wire shaping — the request body and parsing the reply — is Rust:
 * `core/src/providers/openai.rs`. Presets, keys, fetch and quota stay here.
 */

import type { BrainConfig } from "../config";
import type { ChatMessage, ToolDeclaration } from "../types";
import { coreCall } from "../core";
import { platformFetch } from "../tools/httpClient";
import { GROQ_DEFAULT } from "../resolveConfig";
import { ProviderError, retryAfterMsFrom } from "../errorClass";
import * as quota from "../quota";
import type { ChatOpts, LLMProvider, LLMReply, ProviderWire } from "./index";
import { withoutAttachmentBytes } from "./gemini";

export interface CompatPreset {
  label: string;
  chatUrl: string;
  modelsUrl: string;
  /** Groq takes `max_completion_tokens`; Mistral, OpenRouter and NVIDIA take `max_tokens`. */
  maxTokensField: "max_completion_tokens" | "max_tokens";
  /** Groq accepts `reasoning_effort` on gpt-oss/qwen; elsewhere it is left out. */
  reasoningEffort?: boolean;
  /** The documented tool_choice that requires a call (ChatOpts.forceTool). Checked
   *  2026-11-29: Groq and OpenRouter "required", Mistral "any"; NVIDIA NIM documents
   *  none, so it stays on auto. */
  forceChoice?: "required" | "any";
}

export const OPENAI_COMPAT = {
  groq: {
    label: "Groq",
    chatUrl: "https://api.groq.com/openai/v1/chat/completions",
    modelsUrl: "https://api.groq.com/openai/v1/models",
    maxTokensField: "max_completion_tokens",
    reasoningEffort: true,
    forceChoice: "required",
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

  /** Where and how the native phone operator should POST for this route. */
  async wire(route: { model: string; keyIndex: number }): Promise<ProviderWire> {
    const model = this.model(route.model);
    const effort = coreCall<string | null>("providers.openai_reasoning_effort", this.preset, model);
    return {
      url: this.preset.chatUrl,
      headers: { Authorization: `Bearer ${this.key(route.keyIndex)}` },
      model,
      format: "openai",
      maxTokensField: this.preset.maxTokensField,
      ...(effort ? { reasoningEffort: effort } : {}),
    };
  }

  async chat(
    messages: ChatMessage[],
    tools: ToolDeclaration[],
    opts?: ChatOpts,
  ): Promise<LLMReply> {
    // Checked here, before the bytes would cross into the core.
    if (messages.some((message) => message.images?.length || message.docs?.length))
      throw new Error(
        "This provider client cannot send images or PDFs. Choose a Gemini or Vertex AI route.",
      );
    const keyIndex = opts?.keyIndex ?? 0;
    const key = this.key(keyIndex);
    const model = this.model(opts?.model ?? this.cfg.model);

    // tool_choice per preset; caps and reasoning_effort only where the field is accepted
    // (a plain llama 400s on an unknown param). Rust: openai::build_request.
    const body = coreCall<Record<string, unknown>>(
      "providers.openai_request",
      model,
      messages.map(withoutAttachmentBytes),
      tools,
      this.preset,
      {
        maxOutputTokens: opts?.maxOutputTokens,
        disableThinking: opts?.disableThinking,
        forceTool: opts?.forceTool,
      },
    );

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
    const json: unknown = await res.json();
    // A 200 with nothing in it is a failed call, not an answer: OpenRouter's free
    // nemotron did this 3× in a row on 2026-09-23 and the reply would have been
    // blank. As a 5xx the ladder benches the route briefly and tries the next one.
    const reply = coreCall<LLMReply | null>("providers.openai_response", json, this.name);
    if (!reply) {
      throw new ProviderError(`${this.preset.label} returned an empty reply`, {
        status: 502,
        detail: JSON.stringify(json ?? null).slice(0, 2_000),
      });
    }
    quota.onSuccess(route);
    return reply;
  }
}

/**
 * A forced call (tool_choice "required") that the model answered in words: Groq returns
 * 400 `tool_use_failed` with those words in `failed_generation` (Groq community reports,
 * 2025; not in its API reference). That text is the answer, so it is returned as a
 * free-text reply, which the loop checks like any unforced one. The ladder used to throw
 * it away and ask the next model, then the next: a plain question cost several calls.
 * A malformed call (`<function=…>`, raw JSON) stays an error. Rust: `words_instead_of_call`.
 */
export function wordsInsteadOfCall(detail: string): string {
  return coreCall("providers.words_instead_of_call", detail);
}
