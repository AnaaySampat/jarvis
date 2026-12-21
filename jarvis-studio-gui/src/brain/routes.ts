/**
 * The route ladder — every way this config can answer a turn, best first.
 *
 * `resolveConfig` decides what we'd LIKE to answer with. This decides what we
 * actually try when that first choice is unavailable, and (via `quota.ts`)
 * remembers across turns which routes are already spent.
 *
 * The old shape was one provider plus `makeFallback`'s single alternative: a Groq
 * 429 had exactly one place to go, and if that also failed the user was told to
 * come back later. A user with two Groq keys and a Gemini key now has six routes.
 *
 * Mirrors the desktop app's `_model_ladder` in `llm/groq_bridge.py`. Once smart
 * routing has a ranking (modelRanker.ts), it leads: the turn's difficulty picks a
 * tier and every ranked model the keys reach is tried good-enough-tier first. The
 * hardcoded per-provider tiers stay as the tail, for before the first ranking and
 * for a provider whose listing never came back.
 *
 * The ladder's shape for a config (its head, the order of the stretches after it,
 * the built-in per-provider tiers) is decided in the Rust core
 * (`core/src/routing/ladder.rs`) and cached here per config and turn class. What
 * changes between turns is filled in here: the ranked ladders, the quota book, the
 * retired-model remap, dead pooled models and the pooled providers' discoveries.
 */

import type { BrainConfig } from "./config";
import { GEMINI_DEFAULT, GROQ_DEFAULT, VERTEX_DEFAULT } from "./resolveConfig";
import type { ChatModelClass } from "./modelPolicy";
import { liveModelId } from "./modelRemap";
import * as quota from "./quota";
import { catalogModels, isDead } from "./providers/catalog";
import { ladder as rankedLadder, type RankTier } from "./modelRanker";
import { EXTRA_PROVIDERS, type ExtraProviderId } from "./providers/openaiCompat";
import { coreCall } from "./core";
import { orderRoutes } from "./proof";

/** Credentials that can serve a provider, in the order the user entered them.
 *  Vertex authenticates with Service Account JSON rather than an API key, so it
 *  contributes exactly one (keyless) slot. */
export function keyCountFor(cfg: BrainConfig, provider: string): number {
  if (provider === "vertex") return cfg.vertexServiceAccountJson ? 1 : 0;
  return cfg.keys[provider as keyof BrainConfig["keys"]]?.length ?? 0;
}

const isPooled = (p: string) => (EXTRA_PROVIDERS as readonly string[]).includes(p);

/** One stretch of the chain after its head (`Step` in ladder.rs). */
type Step =
  | { kind: "scoped" }
  | { kind: "ranked" }
  | { kind: "models"; provider: string; models: string[] }
  | { kind: "pooled"; provider: string };

/** What the config decides about a turn's ladder (`RoutePlan` in ladder.rs). */
interface RoutePlan {
  google: "vertex" | "gemini";
  scope: string;
  rankTier?: RankTier;
  rankedHead: boolean;
  /** No `model`: the first of a pooled provider's discovered models. */
  head: { provider: string; model?: string };
  steps: Step[];
  groqHeadSteps: Step[];
}

/** Plans by config and turn class. A config changes when the user edits Settings,
 *  so this stays tiny; it is emptied rather than grown past a handful. */
const plans = new Map<string, RoutePlan>();

function planFor(cfg: BrainConfig, requestedClass: ChatModelClass | undefined): RoutePlan {
  const input = {
    tier: cfg.tier || "",
    vertexAccount: Boolean(cfg.vertexServiceAccountJson),
    providerScope: cfg.providerScope || "",
    autoModel: Boolean(cfg.autoModel),
    model: cfg.model || "",
    autoSwitch: cfg.autoSwitchModels !== false,
    requestedClass: requestedClass ?? null,
  };
  const key = JSON.stringify(input);
  let plan = plans.get(key);
  if (!plan) {
    plan = coreCall<RoutePlan>("routing.route_plan", {
      ...input,
      defaults: { gemini: GEMINI_DEFAULT, groq: GROQ_DEFAULT, vertex: VERTEX_DEFAULT },
      pooled: EXTRA_PROVIDERS,
    });
    if (plans.size >= 16) plans.clear();
    plans.set(key, plan);
  }
  return plan;
}

/**
 * Every route worth trying, best first — BEFORE quota filtering.
 *
 * The user's choice decides the head and how far the ladder may stray from it:
 *   - a specific model → that model, then (fallback on) its provider's others, then all;
 *   - Auto on one provider → the best of that provider's models for this turn, then
 *     (fallback on) everything else;
 *   - Auto on Auto → the whole ranking. The fallback switch has nothing to pin here.
 * Tail is graceful degradation: same provider first (identical wire shape and tool
 * support, so the switch is invisible), then the others, then the pooled providers.
 * Last, the ranked models at the front that kept getting this wrong on this phone go behind
 * the other ranked ones (proof.ts). `goal` is a phone task's; without one it's a chat turn.
 */
export function routesFor(
  cfg: BrainConfig,
  requestedClass?: ChatModelClass,
  needsTools = true,
  goal?: string,
): quota.Route[] {
  const plan = planFor(cfg, requestedClass);
  const { google, scope } = plan;

  // Google appears once — whichever of Vertex/Gemini this config talks to.
  const reachable = (p: string) =>
    (p === "gemini" || p === "vertex" ? p === google : true) && keyCountFor(cfg, p) > 0;
  const rankedFor = (allowed: (p: string) => boolean) =>
    rankedLadder(plan.rankTier!, needsTools, (p) => reachable(p) && allowed(p)).filter(
      (r) => !isDead(r.provider, r.model),
    );
  // Smart routing across providers: every ranked model the keys reach. Pooled free
  // providers stay out of it: interleaved by score they led the ladder, and their
  // shared free pools 429 "upstream" most of the time, so each turn paid a string
  // of failures before reaching a key the user owns (2026-09-25). They keep their
  // place as the tail fallback below — unless the user picked one as the provider.
  const ranked = rankedFor((p) => !isPooled(p));
  const scopedRanked = scope === "auto" ? ranked : rankedFor((p) => p === scope);

  const chain: Array<{ provider: string; model: string; ranked: boolean }> = [];
  const inChain = new Map<string, Set<string>>();
  const push = (provider: string, rawModel: string, isRanked = false) => {
    if (!rawModel) return;
    // Substitute any id Google has told us is retired (see modelRemap.ts). Doing
    // it HERE, at the one place every route model enters the chain, means the
    // built-in tiers, the user's configured model and the Auto-mode picks are
    // all covered by one call. Dedupe AFTER remapping, so two ids that now point
    // at the same live model collapse into one route instead of two identical
    // attempts.
    const model = liveModelId(rawModel);
    let models = inChain.get(provider);
    if (!models) inChain.set(provider, (models = new Set()));
    if (models.has(model)) return;
    models.add(model);
    chain.push({ provider, model, ranked: isRanked && !isPooled(provider) });
  };
  const discovered = (provider: string) => catalogModels(provider as ExtraProviderId);

  let head: { provider: string; model: string };
  const headRanked = plan.rankedHead && scopedRanked.length > 0;
  if (headRanked) {
    // The ranking picks the model: the first one with a route that isn't benched
    // right now (so an Auto config doesn't pin a spent model).
    head =
      scopedRanked.find((r) =>
        Array.from({ length: keyCountFor(cfg, r.provider) }).some((_, keyIndex) =>
          quota.usable({ provider: r.provider, model: liveModelId(r.model), keyIndex }),
        ),
      ) ?? scopedRanked[0]!;
  } else {
    // A pinned model, or before the first ranking the built-in pick for this turn.
    const { provider, model } = plan.head;
    head = { provider, model: model ?? discovered(provider)[0] ?? "" };
  }
  push(head.provider, head.model, headRanked);

  for (const step of head.provider === "groq" ? plan.groqHeadSteps : plan.steps) {
    if (step.kind === "scoped") scopedRanked.forEach((r) => push(r.provider, r.model, true));
    else if (step.kind === "ranked") ranked.forEach((r) => push(r.provider, r.model, true));
    else if (step.kind === "models") step.models.forEach((m) => push(step.provider, m));
    // The pooled free providers' models discovered for them (providers/catalog.ts).
    else discovered(step.provider).forEach((m) => push(step.provider, m));
  }

  const order = orderRoutes(
    chain.map((r) => ({ id: `${r.provider}/${r.model}`, ranked: r.ranked })),
    goal,
  );
  const routes: quota.Route[] = [];
  for (const { provider, model } of order.map((i) => chain[i]!)) {
    for (let keyIndex = 0; keyIndex < keyCountFor(cfg, provider); keyIndex++) {
      routes.push({ provider, model, keyIndex });
    }
  }
  return routes;
}

/** routesFor() minus what we already know is spent. Empty means genuinely
 *  exhausted — that, and only that, is when the user hears about a rate limit. */
export function usableRoutes(
  cfg: BrainConfig,
  requestedClass?: ChatModelClass,
  needsTools = true,
  goal?: string,
): quota.Route[] {
  return routesFor(cfg, requestedClass, needsTools, goal).filter((r) => quota.usable(r));
}

/** Ms until a model can answer again, when EVERY route for `cfg` is resting; null while
 *  one is usable (or there are none). The same rule as usableRoutes(): one resting
 *  route among usable ones is not news, the next one answers. Blip shows this. */
export function restingFor(cfg: BrainConfig): number | null {
  const all = routesFor(cfg);
  if (!all.length || all.some((r) => quota.usable(r))) return null;
  const wait = Math.min(...all.map((r) => quota.readyIn(r)));
  return Number.isFinite(wait) ? wait : null;
}
