/**
 * Curated model catalog: real benchmark scores for the model families JARVIS can
 * reach, so smart routing doesn't depend on an LLM's guess.
 *
 * The table (`KNOWN`) and the scoring are Rust: `core/src/routing/catalog.rs`, which
 * mirrors the desktop app's `llm/model_catalog.py` — keep the two tables identical.
 *
 * Scores are the Artificial Analysis Intelligence Index (artificialanalysis.ai,
 * snapshot below). The table is the ground truth; the ranker asks an LLM only about
 * models that aren't in it.
 *
 * To update: re-read the leaderboard, edit KNOWN (catalog.rs AND the desktop), bump
 * SNAPSHOT (catalog.rs AND here — modelCatalog.test.ts checks they agree).
 */

import { coreCall } from "./core";

export type RankTier = "fast" | "mid" | "flagship";

/** When the scores were read off the leaderboard. A constant here because the core
 *  can't be called while modules load; it must equal `SNAPSHOT` in catalog.rs. */
export const SNAPSHOT = "Sep 2026";

/** A number for the core: JSON has no NaN/Infinity, so those travel as `String(n)`. */
const wire = (n: number): number | string => (Number.isFinite(n) ? n : String(n));

/** "nvidia/nemotron-3-super-120b-a12b:free" → "nemotron-3-super-120b-a12b". */
export function normalize(model: string): string {
  return coreCall("routing.catalog_normalize", model || "");
}

/** Non-chat models, and auto-updating aliases (their target is ranked itself). */
export function excluded(model: string): boolean {
  return coreCall("routing.catalog_excluded", model || "");
}

export type CatalogHit = { chat: false } | { score: number; tier: RankTier; basis: string };

/** Score for a known family, {chat:false} for a known non-chat model, null when
 *  the table doesn't know it. */
export function lookup(model: string): CatalogHit | null {
  return coreCall("routing.catalog_lookup", model || "");
}

/** Tier for a model the table doesn't know: small/fast by name, else by score. */
export function tierFor(model: string, score: number): RankTier {
  return coreCall("routing.catalog_tier_for", model || "", wire(score));
}

/** Conservative score for an unknown model with no LLM estimate: below every
 *  tracked current model of its class, so it is only a late fallback. */
export function guessScore(model: string): number {
  return coreCall("routing.catalog_guess_score", model || "");
}

/** What the ranker needs to know about one listed model. */
export interface CatalogFacts {
  excluded: boolean;
  normalized: string;
  hit: CatalogHit | null;
  guess: number;
}

/** `excluded`, `normalize`, `lookup` and `guessScore` for every model in ONE core
 *  call. The ranker looks at every listed model (hundreds with OpenRouter and
 *  NVIDIA); four bridge crossings per model cost more than the answers. */
export function describeAll(models: string[]): CatalogFacts[] {
  if (!models.length) return [];
  return coreCall(
    "routing.catalog_describe",
    models.map((m) => m || ""),
  );
}

/** `tierFor` for each `[model, score]` pair, in one core call. */
export function tiersFor(pairs: Array<[string, number]>): RankTier[] {
  if (!pairs.length) return [];
  return coreCall(
    "routing.catalog_tiers_for",
    pairs.map(([m, score]) => [m || "", wire(score)]),
  );
}

/** Known scores as reference points for the LLM that estimates unknown models. */
export function anchors(limit = 40): string {
  return coreCall("routing.catalog_anchors", wire(limit));
}
