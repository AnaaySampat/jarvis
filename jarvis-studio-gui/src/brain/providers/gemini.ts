/**
 * Gemini / Vertex provider (BYO Google API key over HTTP).
 *
 * Uses the Vertex AI global endpoint when tier=vertex and a project id is set;
 * otherwise the Gemini Developer API (generativelanguage.googleapis.com).
 * API keys (AIza… / AQ.…) authenticate via ?key=; OAuth tokens (ya29.…) via Bearer.
 *
 * The wire shaping — the request body and parsing the reply — is Rust:
 * `core/src/providers/gemini.rs`. Endpoints, credentials, fetch and quota stay here.
 */

import type { BrainConfig } from "../config";
import type { ChatMessage, ToolDeclaration } from "../types";
import { coreCall } from "../core";
import { platformFetch } from "../tools/httpClient";
import { GEMINI_DEFAULT, VERTEX_DEFAULT } from "../resolveConfig";
import { getAccessToken, extractProjectId } from "./vertexAuth";
import { ProviderError, retryAfterMsFrom } from "../errorClass";
import * as quota from "../quota";
import type { ChatOpts, LLMProvider, LLMReply, ProviderWire } from "./index";

/** Build a Gemini `generationConfig` from the per-call knobs. Turning thinking off is
 *  generation-specific (2.5 takes thinkingBudget=0, 3.x and Gemma 4 thinkingLevel
 *  "minimal"); mirrors NativeOperator.kt `thinkingOff`. Rust: `generation_config`. */
function genConfig(model: string, opts?: ChatOpts): Record<string, unknown> | undefined {
  const knobs = { maxOutputTokens: opts?.maxOutputTokens, disableThinking: opts?.disableThinking };
  return (
    coreCall<Record<string, unknown> | null>("providers.gemini_generation_config", model, knobs) ??
    undefined
  );
}

const DEV_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const VERTEX_LOCATION = "global";
const SAFE_MODEL = GEMINI_DEFAULT;
// Vertex has its own publisher-model lifecycle (see resolveConfig.ts) — never fall
// back to the Developer API's default here, it 404s on Vertex.
const VERTEX_SAFE_MODEL = VERTEX_DEFAULT;

function authForKey(key: string): {
  query: Record<string, string>;
  headers: Record<string, string>;
} {
  const k = (key || "").trim();
  if (k.startsWith("ya29.")) {
    return { query: {}, headers: { Authorization: `Bearer ${k}` } };
  }
  // A header, not ?key=: URLs end up in logs and error strings; headers don't.
  return { query: {}, headers: { "x-goog-api-key": k } };
}

export class GeminiProvider implements LLMProvider {
  readonly name: string;
  constructor(private cfg: BrainConfig) {
    this.name = cfg.tier === "vertex" ? "vertex" : "gemini";
  }

  async chat(
    messages: ChatMessage[],
    tools: ToolDeclaration[],
    opts?: ChatOpts,
  ): Promise<LLMReply> {
    const keyIndex = opts?.keyIndex ?? 0;
    const t = await this.target(opts?.model ?? this.cfg.model, keyIndex);
    const body = JSON.stringify(
      buildRequest(messages, tools, genConfig(t.model, opts), opts?.forceTool),
    );
    const res = await platformFetch(opts?.timeoutMs)(t.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...t.headers },
      body,
      signal: opts?.signal,
    });
    // Vertex authenticates with the Service Account JSON, not an API key — one
    // credential, so that route always sits at index 0.
    return t.serviceAccount
      ? this.finalize(res, "vertex", { provider: "vertex", model: t.model, keyIndex: 0 })
      : this.finalize(res, this.name, { provider: this.name, model: t.model, keyIndex });
  }

  /** Where and how the native phone operator should POST for this route. */
  async wire(route: { model: string; keyIndex: number }): Promise<ProviderWire> {
    const t = await this.target(route.model, route.keyIndex);
    return { url: t.url, headers: t.headers, model: t.model, format: "gemini" };
  }

  /** Shared response handling for both auth paths: status check, parse.
   *
   *  Google publishes no x-ratelimit-* headers, so unlike Groq there is nothing to
   *  read on a success — this route's ceilings are learned from its failures. The
   *  noteResponse call still runs so a Retry-After on a 429 is captured. */
  private async finalize(
    res: Response,
    providerLabel: string,
    route: quota.Route,
  ): Promise<LLMReply> {
    quota.noteResponse(route, res.status, res.headers);
    if (!res.ok) {
      const detail = await res.text();
      throw new ProviderError(`${providerLabel} ${res.status}`, {
        status: res.status,
        retryAfterMs: retryAfterMsFrom(res.headers, detail),
        // Long enough to reach Gemini's quotaId (…PerMinute… / …PerDay…), which
        // sits deep in its 429 body — errorClass.limitWindow reads it.
        detail: detail.slice(0, 2_000),
      });
    }
    quota.onSuccess(route);
    return parseResponse(await res.json());
  }

  private endpoint(model: string, action: string): string {
    if (this.cfg.tier === "vertex") {
      const project = (this.cfg.vertexProject || "").trim();
      const region = (this.cfg.vertexRegion || VERTEX_LOCATION).trim() || VERTEX_LOCATION;
      if (project) {
        return (
          `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(project)}` +
          `/locations/${encodeURIComponent(region)}/publishers/google/models/${model}:${action}`
        );
      }
    }
    return `${DEV_API_BASE}/models/${model}:${action}`;
  }

  /**
   * The URL + auth headers for one generateContent call on this route — the single
   * place endpoint and credential knowledge lives, used by chat() and by wire().
   * With a Service Account configured it is Vertex over the JWT→OAuth2 flow;
   * otherwise an API key (AIza…/AQ.… via ?key=, a ya29. token via Bearer).
   */
  private async target(
    requested: string,
    keyIndex: number,
  ): Promise<{
    url: string;
    headers: Record<string, string>;
    model: string;
    serviceAccount: boolean;
  }> {
    if (this.cfg.tier === "vertex" && this.cfg.vertexServiceAccountJson) {
      const saJson = this.cfg.vertexServiceAccountJson;
      const token = await getAccessToken(saJson);
      const project = this.cfg.vertexProject || extractProjectId(saJson);
      const region = (this.cfg.vertexRegion || VERTEX_LOCATION).trim() || VERTEX_LOCATION;
      // The "global" location is a bare host (no region subdomain) — every other
      // region is billed/routed through a region-pinned subdomain instead.
      const host =
        region.toLowerCase() === "global"
          ? "aiplatform.googleapis.com"
          : `${region}-aiplatform.googleapis.com`;
      const model = /^(gemini|gemma)/i.test(requested) ? requested : VERTEX_SAFE_MODEL;
      return {
        url: `https://${host}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(region)}/publishers/google/models/${model}:generateContent`,
        headers: { Authorization: `Bearer ${token}` },
        model,
        serviceAccount: true,
      };
    }
    const key = this.cfg.keys.gemini?.[keyIndex];
    if (!key) throw new Error("Google API key missing — add it in Settings.");
    const model = /^(gemini|gemma)/i.test(requested) ? requested : SAFE_MODEL;
    const { query, headers } = authForKey(key);
    const url = new URL(this.endpoint(model, "generateContent"));
    Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
    const project = (this.cfg.vertexProject || "").trim();
    if (this.cfg.tier === "vertex" && project) {
      headers["x-goog-user-project"] = project;
    }
    return { url: url.toString(), headers, model, serviceAccount: false };
  }
}

/** The `generateContent` body (`GeminiRequest`), as `buildRequest` returns it. */
export interface GeminiRequest {
  contents: Array<{ role: string; parts: unknown[] }>;
  systemInstruction?: { parts: Array<{ text: string }> };
  tools?: Array<{ functionDeclarations: Record<string, unknown>[] }>;
  toolConfig?: { functionCallingConfig: { mode: "ANY" } };
  generationConfig?: Record<string, unknown>;
}

/** Where an attachment's bytes go in a built body (Rust `InlineSlot`). */
interface InlineSlot {
  content: number;
  part: number;
  message: number;
  image?: number;
  doc?: number;
}

/**
 * The request body for `messages` offering `tools`: one systemInstruction, the model's
 * turns as "model", a run of tool results merged into ONE user turn (Vertex 400s unless
 * the responses match the call turn's parts 1:1), mode ANY when `forceTool` and tools
 * are offered. Rust: `build_request`.
 *
 * Images and PDFs are megabytes of base64 the builder only copies, so they don't cross
 * the bridge: the core builds with blank data and says where each one goes.
 */
export function buildRequest(
  messages: ChatMessage[],
  tools: ToolDeclaration[],
  generationConfig?: Record<string, unknown>,
  forceTool?: boolean,
): GeminiRequest {
  const { body, inline } = coreCall<{ body: GeminiRequest; inline: InlineSlot[] }>(
    "providers.gemini_request",
    messages.map(withoutAttachmentBytes),
    tools,
    generationConfig ?? null,
    Boolean(forceTool),
  );
  for (const slot of inline) {
    const m = messages[slot.message]!;
    const data = slot.doc === undefined ? m.images![slot.image!]! : m.docs![slot.doc]!.data;
    (
      body.contents[slot.content]!.parts[slot.part] as { inlineData: { data: string } }
    ).inlineData.data = data;
  }
  return body;
}

/** What a provider reads of a message, with attachment bytes left blank. */
export function withoutAttachmentBytes(m: ChatMessage): Partial<ChatMessage> {
  return {
    role: m.role,
    content: m.content,
    toolCallId: m.toolCallId,
    toolName: m.toolName,
    toolCalls: m.toolCalls,
    images: m.images?.map(() => ""),
    docs: m.docs?.map((doc) => ({ mime: doc.mime, data: "" })),
  };
}

interface GeminiPart {
  text?: unknown;
  thought?: unknown;
  functionCall?: { name?: string; args?: unknown };
  thoughtSignature?: unknown;
}

/** Parse a `generateContent` reply: the text (minus `thought: true` reasoning parts),
 *  the function calls, and `cutOff` when it stopped at MAX_TOKENS. Rust: `parse_response`. */
export function parseResponse(
  json: {
    candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  } | null,
): LLMReply {
  return coreCall("providers.gemini_response", json ?? null);
}
