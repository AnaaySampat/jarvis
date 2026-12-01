/**
 * Which models the pooled free providers (OpenRouter, NVIDIA NIM, Mistral) should be
 * asked — discovered from each provider's own /models listing, cached on device.
 *
 * Discovered, never pinned. "Every pinned model id is a time bomb" (ARCHITECTURE §2)
 * applies double here: OpenRouter's free catalog listed 21 models on 2026-09-23,
 * none of which existed a few months earlier. So each provider keeps a ranked list of
 * candidates, re-read whenever keys change or the app starts, and routes through the
 * best two that haven't 404'd for this key ([markModelDead]); a provider with no
 * picks simply contributes no routes.
 *
 * `routesFor()` runs synchronously on every turn, so the picks are read from an
 * in-memory copy of the cache; `refreshCatalog()` does the network work.
 *
 * The pickers (what counts as a usable free chat model) are Rust:
 * `core/src/providers/catalog.rs`. Listings, cache and dead marks stay here.
 */

import { coreCall } from "../core";
import { platformFetch } from "../tools/httpClient";
import { makeKV, readJson, writeJson, type KV } from "../memory/store";
import { EXTRA_PROVIDERS, OPENAI_COMPAT, type ExtraProviderId } from "./openaiCompat";
import { recordDiscovered } from "../modelRanker";

const STORAGE_KEY = "jarvis.catalog.v1";
const DEAD_KEY = "jarvis.catalog.dead.v1";
const PICKS_PER_PROVIDER = 2;
/** A listed model can 404 for THIS account (NVIDIA lists models a free key can't
 *  call: both 2026-09-23 picks answered "Function not found for account"). Skip it
 *  for a week — long enough not to pay the 404 again, short enough that a new key or
 *  a model that gets deployed is retried. */
const DEAD_FOR_MS = 7 * 24 * 60 * 60 * 1000;

let kv: KV | null = null;
let cache: Partial<Record<ExtraProviderId, string[]>> | null = null;

function store(): KV {
  if (!kv) kv = makeKV();
  return kv;
}

/** Test seam: swap in a fake KV and forget the in-memory copy. */
export function setCatalogStorage(next: KV | null): void {
  kv = next;
  cache = null;
}

const deadKey = (provider: string, model: string) => `${provider}/${model}`;

export function isDead(provider: string, model: string, now = Date.now()): boolean {
  const at = readJson<Record<string, number>>(store(), DEAD_KEY, {})[deadKey(provider, model)];
  return at != null && now - at < DEAD_FOR_MS;
}

/** Record that [model] can't be called with this key (it 404'd), so the next
 *  candidate takes its place in [catalogModels]. */
export function markModelDead(provider: string, model: string, now = Date.now()): void {
  const dead = readJson<Record<string, number>>(store(), DEAD_KEY, {});
  for (const [k, at] of Object.entries(dead)) if (now - at >= DEAD_FOR_MS) delete dead[k];
  dead[deadKey(provider, model)] = now;
  writeJson(store(), DEAD_KEY, dead);
}

/** The model ids to route through [provider], best first. Empty until discovered. */
export function catalogModels(provider: ExtraProviderId): string[] {
  return candidates(provider)
    .filter((m) => !isDead(provider, m))
    .slice(0, PICKS_PER_PROVIDER);
}

/** Every ranked candidate for [provider], dead ones included. */
function candidates(provider: ExtraProviderId): string[] {
  if (!cache) cache = readJson(store(), STORAGE_KEY, {});
  return cache[provider] ?? [];
}

/** Test seam / manual override. */
export function setCatalog(picks: Partial<Record<ExtraProviderId, string[]>>): void {
  cache = { ...picks };
  writeJson(store(), STORAGE_KEY, cache);
}

/**
 * Re-read each keyed provider's model list and keep its best picks. Never throws; a
 * provider that fails keeps its previous picks (a blip shouldn't drop working routes)
 * and one with no key is cleared. Returns how many models each provider now offers.
 */
export async function refreshCatalog(
  keys: Partial<Record<ExtraProviderId, string>>,
): Promise<Partial<Record<ExtraProviderId, number>>> {
  const next: Partial<Record<ExtraProviderId, string[]>> = {};
  const counts: Partial<Record<ExtraProviderId, number>> = {};
  await Promise.all(
    EXTRA_PROVIDERS.map(async (provider) => {
      const key = (keys[provider] || "").split(/[\n,]/)[0]?.trim();
      if (!key) return;
      try {
        const res = await platformFetch()(OPENAI_COMPAT[provider].modelsUrl, {
          method: "GET",
          headers: { Authorization: `Bearer ${key}` },
        });
        if (!res.ok) throw new Error(`${provider} models ${res.status}`);
        next[provider] = PICKERS[provider]((await res.json()) as ModelListing);
      } catch {
        next[provider] = candidates(provider);
      }
    }),
  );
  setCatalog(next);
  // Smart routing ranks every candidate (dead ones are skipped at routing time).
  recordDiscovered(Object.fromEntries(EXTRA_PROVIDERS.map((p) => [p, next[p] ?? []])));
  for (const provider of Object.keys(next) as ExtraProviderId[]) {
    counts[provider] = catalogModels(provider).length;
  }
  return counts;
}

// ── Pickers: what counts as a usable free chat model on each provider ─────────────
// Each keeps up to 8 ranked candidates, so a pick that turns out dead is replaced from
// the last listing without another network call. Rust: core/src/providers/catalog.rs.

/** The slice of an OpenAI-style GET /models listing the pickers read. */
interface ModelListing {
  data?: Array<{
    id?: unknown;
    supported_parameters?: string[];
    capabilities?: { completion_chat?: boolean; function_calling?: boolean };
    deprecation?: unknown;
  }>;
}

/** Only the fields the pickers read cross into the core: OpenRouter's full listing
 *  (descriptions, pricing…) is hundreds of KB. Odd shapes go as they are, for the core
 *  to judge as the TypeScript did. */
function listingFacts(json: ModelListing): unknown {
  const data: unknown = json?.data;
  if (!Array.isArray(data)) return json ?? null;
  return {
    data: data.map((m) =>
      m && typeof m === "object" && !Array.isArray(m)
        ? {
            id: m.id,
            supported_parameters: m.supported_parameters,
            capabilities: m.capabilities,
            deprecation: m.deprecation,
          }
        : m,
    ),
  };
}

/** Free (`:free`), tool-capable (the chat loop sends tools), general, mid-to-large:
 *  a stated 20–150B largest first, then unsized ids. */
export function pickOpenRouter(json: ModelListing): string[] {
  return coreCall("providers.pick_openrouter", listingFacts(json));
}

/** Mistral publishes capabilities per model and stable "-latest" aliases: prefer
 *  those aliases (small first — fast), else any chat + function-calling model. */
export function pickMistral(json: ModelListing): string[] {
  return coreCall("providers.pick_mistral", listingFacts(json));
}

/** NVIDIA's listing carries no capability flags, so choose instruct-tuned general
 *  models by name, same size preference as OpenRouter — after the one model a free key
 *  was seen to answer on (2026-09-23), which the name filter would drop. */
export function pickNvidia(json: ModelListing): string[] {
  return coreCall("providers.pick_nvidia", listingFacts(json));
}

const PICKERS: Record<ExtraProviderId, (json: ModelListing) => string[]> = {
  openrouter: pickOpenRouter,
  mistral: pickMistral,
  nvidia: pickNvidia,
};
