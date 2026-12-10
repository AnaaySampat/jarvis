/**
 * Map stored onboarding/settings → BrainConfig.
 * Picks provider tier from explicit provider_mode or the selected model.
 * Tiers on mobile: Vertex AI (Service Account JSON), Gemini Developer API, Groq.
 * The choice itself is the Rust core's (core/src/routing/tier.rs).
 */

import type { BrainConfig } from "./config";
import { coreCall } from "./core";

export const GROQ_DEFAULT = "openai/gpt-oss-120b";
// Confirmed live on this account 2026-09-22 (Settings model discovery). Google
// retires ids on a schedule: 2.0-flash and 2.0-flash-lite both 404'd that day with
// "no longer available. Please update your code to use models/gemini-3.6-flash".
// modelRemap.ts now reads that replacement out of the 404 and substitutes it, so a
// stale constant here costs one failed request rather than a day-long outage.
export const GEMINI_DEFAULT = "gemini-3.6-flash";
// Vertex AI's publisher-model catalog is a separate lifecycle from the Gemini Developer
// API's — confirmed live 2026-07-04 that this project's Vertex catalog 404s on
// gemini-2.0-flash (retired from Vertex) while gemini-2.5-flash resolves in both
// "global" and region-pinned locations. Keep Vertex on its own default so a future
// Gemini Developer API deprecation/change doesn't silently break Vertex or vice versa.
// 2026-07-05: matched to the Windows app's verified-working default
// (jarvis-studio-backend/llm/groq_bridge.py DEFAULT_MODEL) — gemini-3.5-flash is the
// flagship/mid-tier default there, confirmed callable on the same project's Vertex
// global endpoint. The mobile app was stuck one generation behind on a stale pick.
export const VERTEX_DEFAULT = "gemini-3.5-flash";

export interface StoredKeys {
  geminiKey?: string;
  groqKey?: string;
  openrouterKey?: string;
  mistralKey?: string;
  nvidiaKey?: string;
  tavilyKey?: string;
  keenableKey?: string;
  model?: string;
  pinnedLocation?: string;
  /** auto | vertex | gemini | groq | openrouter | nvidia | mistral */
  providerMode?: string;
  vertexSaJson?: string;
}

/**
 * Split one stored secret into the several credentials it may hold, newline- or
 * comma-separated. Free-tier quota is metered per key, so pasting three Groq keys
 * triples the headroom; the storage format stays a single string (no Keystore
 * migration, no new secret fields). Order is preserved and duplicates dropped —
 * the ladder walks these in order, so the user's first key stays their primary.
 */
export function splitKeys(raw?: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(/[\n,]/)) {
    const key = part.trim();
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/** The decided part of a BrainConfig (core/src/routing/tier.rs TierChoice). */
interface TierChoice {
  tier: BrainConfig["tier"];
  model: string;
  autoModel: boolean;
  providerScope: string;
}

/** The project a Vertex service account belongs to, "" when it can't be read. */
function vertexProject(saJson?: string): string {
  try {
    const parsed = JSON.parse(saJson || "{}");
    return parsed.project_id || "";
  } catch {
    return "";
  }
}

/**
 * Resolve tier + a concrete model id the chosen provider can actually serve. The
 * choice is the Rust core's (`routing.resolve_tier`): it gets which credentials exist,
 * never the keys. The keys are split and attached here.
 */
export function resolveBrainConfig(stored: StoredKeys): BrainConfig {
  const keys: BrainConfig["keys"] = {};
  const geminiKeys = splitKeys(stored.geminiKey);
  const groqKeys = splitKeys(stored.groqKey);
  if (geminiKeys.length) keys.gemini = geminiKeys;
  if (groqKeys.length) keys.groq = groqKeys;
  // The pooled free providers only ever add fallback routes (routes.ts); Tavily is
  // web search only, never a route.
  for (const [id, raw] of [
    ["openrouter", stored.openrouterKey],
    ["mistral", stored.mistralKey],
    ["nvidia", stored.nvidiaKey],
    ["tavily", stored.tavilyKey],
    ["keenable", stored.keenableKey],
  ] as const) {
    const split = splitKeys(raw);
    if (split.length) keys[id] = split;
  }
  const choice = coreCall<TierChoice>("routing.resolve_tier", {
    model: stored.model || "",
    providerMode: stored.providerMode || "",
    has: {
      vertex: Boolean(stored.vertexSaJson),
      gemini: Boolean(keys.gemini),
      groq: Boolean(keys.groq),
      openrouter: Boolean(keys.openrouter),
      nvidia: Boolean(keys.nvidia),
      mistral: Boolean(keys.mistral),
    },
    defaults: { gemini: GEMINI_DEFAULT, groq: GROQ_DEFAULT, vertex: VERTEX_DEFAULT },
  });
  const cfg: BrainConfig = {
    tier: choice.tier,
    model: choice.model,
    autoModel: choice.autoModel,
    keys,
    pinnedLocation: stored.pinnedLocation || "",
  };
  if (choice.tier === "vertex") {
    cfg.vertexProject = vertexProject(stored.vertexSaJson);
    // "global" (not a region-pinned subdomain) is the broadest endpoint — it serves
    // both the established Gemini generations and new releases (Gemini 3 series
    // launched global-only) without a per-model region map to keep in sync.
    cfg.vertexRegion = "global";
    cfg.vertexServiceAccountJson = stored.vertexSaJson;
  }
  cfg.providerScope = choice.providerScope;
  return cfg;
}
