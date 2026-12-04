/**
 * Gemini / Vertex provider (BYO Google API key over HTTP).
 *
 * Uses the Vertex AI global endpoint when tier=vertex and a project id is set;
 * otherwise the Gemini Developer API (generativelanguage.googleapis.com).
 * API keys (AIza… / AQ.…) authenticate via ?key=; OAuth tokens (ya29.…) via Bearer.
 */

import type { BrainConfig } from "../config";
import type { ChatMessage, ToolCall, ToolDeclaration } from "../types";
import { parseToolArguments } from "../tools/validation";
import { toGeminiTools } from "../tools/registry";
import { platformFetch } from "../tools/httpClient";
import { GEMINI_DEFAULT, VERTEX_DEFAULT } from "../resolveConfig";
import { getAccessToken, extractProjectId } from "./vertexAuth";
import { ProviderError, retryAfterMsFrom } from "../errorClass";
import * as quota from "../quota";
import { coreCall } from "../core";
import type { ChatOpts, LLMProvider, LLMReply, ProviderWire } from "./index";

/** Build a Gemini `generationConfig` from the per-call knobs. Turning thinking off is
 *  generation-specific (measured 2026-09-25): 2.5 takes thinkingBudget=0 and 400s on
 *  thinkingLevel; 3.x 400s on budget 0 and takes thinkingLevel="minimal". Mirrors
 *  NativeOperator.kt `thinkingOff`. A chat round's cap (`opts.thinking`) takes the same
 *  two forms: a 2.5 budget, a 3.x level (`generation_config`'s `capped`). */
function genConfig(model: string, opts?: ChatOpts): Record<string, unknown> | undefined {
  // Rust: providers::gemini::generation_config. Gemma 4 thinks by default and ignores
  // includeThoughts:false, so its reasoning came back as extra text parts and was spoken
  // as the answer (2026-09-25); it is always minimal (Gemma takes minimal|high only, and
  // 400s on thinkingBudget).
  const knobs = {
    maxOutputTokens: opts?.maxOutputTokens,
    disableThinking: opts?.disableThinking,
    thinking: opts?.thinking,
  };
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
      buildRequest(messages, tools, genConfig(t.model, opts), opts?.forceTool, t.model),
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

  /** The origin chat() posts to: the one target() builds, without a credential. */
  origin(): string {
    if (this.cfg.tier === "vertex" && this.cfg.vertexServiceAccountJson)
      return `https://${this.vertexHost()}`;
    return new URL(this.endpoint("_", "generateContent")).origin;
  }

  /** The Vertex host a Service Account call goes to: the "global" location is a bare
   *  host (no region subdomain); every other region is billed/routed through a
   *  region-pinned subdomain instead. */
  private vertexHost(): string {
    const region = (this.cfg.vertexRegion || VERTEX_LOCATION).trim() || VERTEX_LOCATION;
    return region.toLowerCase() === "global"
      ? "aiplatform.googleapis.com"
      : `${region}-aiplatform.googleapis.com`;
  }

  /** Shared response handling for both auth paths: status check, parse.
   *
   *  Google publishes no x-ratelimit-* headers, so unlike Groq there is nothing to
   *  read on a success — this route's ceilings are learned from its failures. The
   *  noteResponse call still runs so a Retry-After on a 429 is captured.
   *
   *  A 200 with no answer in it is a failed call (`noAnswer`), as in openaiCompat. It
   *  used to come back as an empty answer: the ladder took it, and the loop asked the
   *  same model again. */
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
    const json = (await res.json()) as GeminiResponse | null;
    const reply = parseResponse(json, route.model);
    if (!reply.text && !reply.toolCalls.length) throw noAnswer(json, providerLabel);
    quota.onSuccess(route);
    return reply;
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
      const host = this.vertexHost();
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

/** Google's documented `thoughtSignature` for a function call the model didn't make
 *  (history from another model): that part's signature check is skipped. */
export const SKIP_SIGNATURE = "skip_thought_signature_validator";

/**
 * The messages whose first call must carry SKIP_SIGNATURE in a request to `model`: steps
 * of the current turn (after the last user message with text) that another route answered
 * (Groq winning the hedge, a fallback Gemini model), or that came back unsigned. Gemini 3
 * 400s on those, and then the ladder skipped every Gemini 3 model for the rest of the
 * request. Rust: `providers::gemini::unsigned_steps`, fed one small summary per message.
 */
function unsignedSteps(messages: ChatMessage[], model?: string): Set<number> {
  if (!model || !messages.some((m) => m.role === "assistant" && m.toolCalls?.length))
    return new Set();
  const steps = messages.map((m) => {
    if (m.role === "user" && m.content) return { userText: true };
    const first = m.role === "assistant" ? m.toolCalls?.[0] : undefined;
    return first ? { calls: true, model: first.model, signed: !!first.thoughtSignature } : {};
  });
  return new Set(coreCall<number[]>("providers.gemini_unsigned_steps", model, steps));
}

/** The generateContent body. `model` is the one it goes to: a thought signature is only
 *  sent back to the model that made it (`unsignedSteps`); without it they go as they are. */
export function buildRequest(
  messages: ChatMessage[],
  tools: ToolDeclaration[],
  generationConfig?: Record<string, unknown>,
  forceTool?: boolean,
  model?: string,
) {
  const systemParts: string[] = [];
  const contents: Array<{ role: string; parts: unknown[] }> = [];
  // Tracks the in-progress "user" turn merging a RUN of consecutive tool-result
  // messages. loop.ts emits one `role:"tool"` ChatMessage per call when the model
  // makes several tool calls in one turn (runTurn's inner for-loop) — Gemini/Vertex
  // requires ALL of those functionResponse parts to land in a SINGLE following
  // turn, matching the model turn's functionCall part count 1:1. Emitting one
  // "user" content entry per tool message (the old behaviour) split them across
  // separate turns instead, which is exactly what produced the Vertex 400 "number
  // of function response parts is equal to the number of function call parts"
  // error on any reply that used more than one tool at once.
  let toolGroup: { role: string; parts: unknown[] } | null = null;
  const unsigned = unsignedSteps(messages, model);

  for (const [i, m] of messages.entries()) {
    if (m.role === "system") {
      systemParts.push(m.content);
      toolGroup = null;
      continue;
    }
    if (m.role === "tool") {
      const name = m.toolName || m.toolCallId || "tool";
      if (!toolGroup) {
        toolGroup = { role: "user", parts: [] };
        contents.push(toolGroup);
      }
      toolGroup.parts.push({ functionResponse: { name, response: safeJson(m.content) } });
      if (m.images) {
        for (const b64 of m.images) {
          toolGroup.parts.push({ inlineData: { mimeType: "image/jpeg", data: b64 } });
        }
      }
      continue;
    }
    toolGroup = null; // any non-tool message ends the current run
    if (m.role === "assistant" && m.toolCalls?.length) {
      const parts: unknown[] = [];
      if (m.content) parts.push({ text: m.content });
      const skip = unsigned.has(i);
      m.toolCalls.forEach((tc, j) => {
        // Round-tripped verbatim on the same part, or Gemini 3 400s from the 2nd round on
        // ("missing a thought_signature"); only the first call of a step carries one.
        const signature = skip ? (j === 0 ? SKIP_SIGNATURE : undefined) : tc.thoughtSignature;
        parts.push({
          functionCall: { name: tc.name, args: tc.args ?? {} },
          ...(signature ? { thoughtSignature: signature } : {}),
        });
      });
      contents.push({ role: "model", parts });
      continue;
    }

    const parts: unknown[] = [];
    if (m.content) parts.push({ text: m.content });
    if (m.images) {
      for (const b64 of m.images) {
        parts.push({
          inlineData: {
            mimeType: "image/jpeg",
            data: b64,
          },
        });
      }
    }
    for (const doc of m.docs ?? [])
      parts.push({ inlineData: { mimeType: doc.mime, data: doc.data } });
    if (parts.length === 0) continue;
    contents.push({
      role: m.role === "assistant" ? "model" : "user",
      parts,
    });
  }

  return {
    contents,
    ...(systemParts.length
      ? { systemInstruction: { parts: [{ text: systemParts.join("\n\n") }] } }
      : {}),
    ...(tools.length ? { tools: [{ functionDeclarations: toGeminiTools(tools) }] } : {}),
    // "Model is constrained to always predicting a function call" (ToolConfig, mode ANY).
    ...(forceTool && tools.length
      ? { toolConfig: { functionCallingConfig: { mode: "ANY" } } }
      : {}),
    ...(generationConfig ? { generationConfig } : {}),
  };
}

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return { result: s };
  }
}

interface GeminiPart {
  text?: unknown;
  thought?: unknown;
  functionCall?: { name?: string; args?: unknown };
  thoughtSignature?: unknown;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
}

/** Numbers this process's Gemini calls. Gemini sends no call ids, and one counting from 0
 *  each reply gave every round a `gemini-0`: duplicate ids once a later round of the same
 *  request went to an OpenAI-style provider, which pairs results with calls by id. */
let callSeq = 0;

/** The reply's text and calls. `model` (the one that answered) goes on each call, so a
 *  later round knows whose thought signature it carries. */
export function parseResponse(json: GeminiResponse | null, model?: string): LLMReply {
  const parts = json?.candidates?.[0]?.content?.parts ?? [];
  let text = "";
  const toolCalls: ToolCall[] = [];
  for (const p of parts) {
    // Reasoning, not answer — never show or speak it.
    if (typeof p.text === "string" && p.thought !== true) text += p.text;
    if (p.functionCall) {
      toolCalls.push({
        id: `gemini-${callSeq++}`,
        name: p.functionCall.name ?? "",
        ...parseToolArguments(Object.hasOwn(p.functionCall, "args") ? p.functionCall.args : {}),
        ...(typeof p.thoughtSignature === "string" ? { thoughtSignature: p.thoughtSignature } : {}),
        ...(model ? { model } : {}),
      });
    }
  }
  const cutOff = json?.candidates?.[0]?.finishReason === "MAX_TOKENS";
  return { text: text.trim(), toolCalls, ...(cutOff ? { cutOff } : {}) };
}

/**
 * The error for a 200 with no text and no call. A finish reason other than STOP (a
 * malformed or unexpected call, a safety or recitation block, the output limit spent on
 * thinking) or a blocked prompt is about this request on this model: a 400, which the
 * ladder answers by asking the next model without benching this one, so the same block
 * is never asked again in a loop. A plain empty reply is a 502: the route is benched
 * briefly, as an empty OpenAI-style 200 is.
 */
function noAnswer(json: GeminiResponse | null, label: string): ProviderError {
  const reason = json?.candidates?.[0]?.finishReason;
  const blocked = json?.promptFeedback?.blockReason;
  const why = blocked
    ? `blockReason ${blocked}`
    : reason && reason !== "STOP" && reason !== "FINISH_REASON_UNSPECIFIED"
      ? `finishReason ${reason}`
      : "";
  return new ProviderError(`${label} returned no answer${why ? ` (${why})` : ""}`, {
    status: why ? 400 : 502,
    detail: why || JSON.stringify(json ?? null).slice(0, 2_000),
  });
}
