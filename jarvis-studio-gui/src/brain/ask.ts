/**
 * One model call, walking the route ladder until something answers.
 *
 * Its own module rather than part of `loop.ts` because BOTH the chat loop and the
 * on-phone operator (`tools/dispatch.ts`) need it, and `loop.ts` already imports
 * dispatch — putting it there makes those two files import each other.
 *
 * Replaces the old "retry once after 3.5s, then try the single other provider"
 * shape. Two things changed that matter: a route that fails is REMEMBERED (so the
 * next turn skips it instead of paying another 429 to learn the same thing), and
 * there are as many routes as the user has models × keys instead of two.
 */

import type { BrainConfig } from "./config";
import type { ChatMessage, ToolDeclaration } from "./types";
import { chatThinking, taskModelClass } from "./modelPolicy";
import { providerFor, type LLMReply } from "./providers";
import { routesFor } from "./routes";
import * as quota from "./quota";
import {
  isFatalForRoute,
  isKeyRejected,
  isModelGone,
  isRateLimitSignal,
  isRetryable,
  limitWindow,
  ProviderError,
  retiredModelReplacement,
} from "./errorClass";
import { recordRemap } from "./modelRemap";
import { markModelDead } from "./providers/catalog";
import { EXTRA_PROVIDERS, isCompatProvider } from "./providers/openaiCompat";
import { markNoTools } from "./modelRanker";
import { markWarm, warmRoutes } from "./providers/preconnect";
import { coreCall } from "./core";
import { isOffline } from "./tools/httpClient";

/** The ladder's answer when the phone has no connection: every route fails as a network
 *  error, which is no reason to quote a quota wait. Same words as httpClient's. */
export const OFFLINE_REPLY = "You're offline — I can't reach the internet right now.";
/** Every route left is parked because its provider rejected the key (`isKeyRejected`). */
export const KEY_REJECTED_REPLY =
  "Your AI provider rejected the API key, sir. Check or replace it in Settings, then ask again.";

/** Routes whose key the provider rejected. A rejected route is benched for a day, so the
 *  next turn finds it unusable without asking it; this is how that turn still knows why.
 *  A route that answers is forgotten here, and saving keys clears the bench. */
const rejectedKeys = new Set<string>();
const routeKey = (r: quota.Route) => `${r.provider}/${r.model}#${r.keyIndex}`;

/** Raised when the whole ladder is spent. Its message is the honest wait time. */
export class ExhaustedError extends Error {
  /** The last route's failure: a 400 there means the models answered this request badly
   *  (a malformed forced call), not that quota ran out. */
  readonly lastError: unknown;
  constructor(message: string, lastError: unknown = null) {
    super(message);
    this.name = "ExhaustedError";
    this.lastError = lastError;
  }
}

/**
 * Take a failed route out of rotation. Returns true when the failure is
 * MODEL-level (404), so the caller skips that model's sibling keys rather than
 * burning one attempt per key on a route that cannot work for any of them.
 */
function benchRoute(route: quota.Route, err: unknown): boolean {
  const detail = err instanceof ProviderError ? err.detail : String((err as Error)?.message ?? err);
  quota.learnLimit(route, detail);
  if (isKeyRejected(err)) rejectedKeys.add(routeKey(route));
  else rejectedKeys.delete(routeKey(route)); // parked for another reason now

  // Google retires model ids and names the replacement in the 404 itself. Record
  // it so routesFor() substitutes the live id from the next turn onward, instead
  // of this route staying dead until someone edits a constant. Without this the
  // whole Gemini tier parks for a DAY, every request piles onto the other
  // provider, and the user's first symptom is that provider's rate limit —
  // which is exactly how 2026-09-22 played out.
  const replacement = retiredModelReplacement(err);
  if (replacement) {
    recordRemap(route.model, replacement);
    console.warn(`[route] ${route.model} is retired -> using ${replacement} from now on`);
  }

  const held = quota.bench(route, {
    retryAfterMs: err instanceof ProviderError ? err.retryAfterMs : null,
    quotaSignal: isRateLimitSignal(err),
    window: limitWindow(err),
    // A rejected key or a missing model won't come back within a cooldown, and
    // re-trying it every 90s just wastes the user's turns. Saving keys in
    // Settings clears every bench, which is the action that actually fixes these.
    ...(isFatalForRoute(err) ? { durationMs: quota.DAY, quotaSignal: false } : {}),
  });
  console.warn(
    `[route] ${route.provider}/${route.model}#${route.keyIndex} benched ${quota.formatEta(held)}`,
    detail.slice(0, 160),
  );
  // A pooled provider's model that 404s is listed but not callable with this key —
  // swap in the next discovered candidate rather than losing the provider for a day.
  if (isModelGone(err) && (EXTRA_PROVIDERS as readonly string[]).includes(route.provider)) {
    markModelDead(route.provider, route.model);
  }
  return isModelGone(err);
}

/**
 * Feed a route the NATIVE phone operator benched mid-task back into the shared
 * quota table, so the next chat turn skips it instead of paying another 429 to
 * rediscover what the operator already learned.
 */
export function benchFromNative(b: {
  provider: string;
  model: string;
  keyIndex: number;
  status: number;
  detail: string;
  retryAfterMs: number | null;
}): void {
  benchRoute(
    { provider: b.provider, model: b.model, keyIndex: b.keyIndex },
    new ProviderError(`${b.provider} ${b.status}`, {
      status: b.status,
      retryAfterMs: b.retryAfterMs,
      detail: b.detail,
    }),
  );
}

export type RouteEvent = "request" | "fallback" | "hedge";
export interface AskOpts {
  maxOutputTokens?: number;
  disableThinking?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  onRouteEvent?: (event: RouteEvent) => void;
  /** Passed to every route as ChatOpts.forceTool. */
  forceTool?: boolean;
  /** A chat round (turn/model.ts): cap the model's thinking by the request's class
   *  (`modelPolicy.chatThinking`), passed to every route as ChatOpts.thinking. The
   *  thinking is most of a round's wait, and a voice turn hears nothing until it ends.
   *  Off for the completion review and the artifact writer, which keep the default. */
  capThinking?: boolean;
  /** A long write (make_artifact: a whole page can take a minute) is slow by nature: no
   *  hedge after 6s, which would only spend a second model's quota on the same write, and
   *  no latency sample, which would push a good model behind the rest for chat. */
  longWrite?: boolean;
  /** One line per model request as it settles ("gemini-2.5-flash ok 3.1s", "… HTTP 429 0.4s"):
   *  release builds keep the console from logcat, so the Tasks sheet shows these instead. */
  onAttempt?: (line: string) => void;
  /** The model whose reply is being returned, as "provider/model". */
  onAnswered?: (route: string) => void;
}

/** A failed request in a few words: the HTTP status, or the error's first words. */
function attemptError(err: unknown): string {
  if (err instanceof ProviderError && err.status) {
    // A 4xx other than a rate limit says what was wrong with the request: keep its message.
    const why =
      err.status >= 400 && err.status < 500 && err.status !== 429
        ? (err.detail.match(/"message"\s*:\s*"([^"]{1,60})/)?.[1] ?? err.detail.slice(0, 60))
        : "";
    return `HTTP ${err.status}${why ? ` (${why.replace(/\s+/g, " ")})` : ""}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/abort|timed? ?out/i.test(msg)) return "timeout";
  if (/^Network request/i.test(msg)) return "network error";
  return msg.replace(/\s+/g, " ").slice(0, 40);
}

/**
 * The honest "nothing left to try" message.
 *
 * With switching off, "every model I can reach" would be a lie — we deliberately
 * only reached for one. Name it, and point at the switch that changes it, so a
 * rate-limited turn doesn't look like a broken app.
 */
function exhausted(
  cfg: BrainConfig,
  routes: quota.Route[],
  lastError: unknown = null,
): ExhaustedError {
  const attemptedModel = routes[0]?.model ?? cfg.model;
  // The quota sentence is only true when quota is the reason: offline, or every route
  // parked over a rejected key, says what actually stops the turn.
  if (isOffline()) return new ExhaustedError(OFFLINE_REPLY, lastError);
  if (
    routes.length &&
    routes.every((r) => rejectedKeys.has(routeKey(r)) && !quota.usable(r))
  ) {
    return new ExhaustedError(KEY_REJECTED_REPLY, lastError);
  }
  // Leave a trace. "I've used up the free quota on every model I can reach" is the
  // single most common way a phone task dies, and until now it logged NOTHING —
  // the route that failed, why, and how long it is parked for were all invisible,
  // so the only diagnosis available was guesswork. A phone task spends one call
  // per step, so it reaches this far sooner than a chat turn does.
  const snap = quota.snapshot();
  console.warn(
    `[route] EXHAUSTED — no usable route left (attempted ${attemptedModel || "?"}). ` +
      `Benched: ${
        snap.benched.length
          ? snap.benched
              .map((b) => `${b.route.replace(//g, "/")} (${b.secondsLeft}s left)`)
              .join(", ")
          : "none"
      }`,
  );
  if (cfg.autoSwitchModels === false && attemptedModel) {
    return new ExhaustedError(
      `${quota.exhaustedMessage(attemptedModel)} Automatic model switching is off, so I didn't ` +
        `try any other model — turn it on in Settings if you'd rather I fall back.`,
      lastError,
    );
  }
  return new ExhaustedError(quota.exhaustedMessage(), lastError);
}

export async function chatOverLadder(
  convo: ChatMessage[],
  tools: ToolDeclaration[],
  cfg: BrainConfig,
  onFallback?: (msg: string) => void,
  opts?: AskOpts,
): Promise<LLMReply> {
  // The same ladder is used for a post-tool follow-up, so look back for the
  // actual user request rather than classifying raw tool output as a new task.
  const userText = [...convo].reverse().find((m) => m.role === "user")?.content ?? "";
  // The class also picks the smart-routing tier for a pinned model's fallbacks.
  const requestedClass = opts?.disableThinking ? "dumb" : taskModelClass(userText);
  const thinking = opts?.capThinking ? chatThinking(requestedClass) : undefined;
  // Both user attachments and tool screenshots must reach a client that sends pixels.
  // Keep the restriction for every round, fallback and hedge carrying those images.
  const hasPhoto = convo.some((m) => Boolean(m.images?.length || m.docs?.length));
  const allRoutes = fastFirst(routesFor(cfg, requestedClass, tools.length > 0)).filter(
    (r) => !hasPhoto || !isCompatProvider(r.provider),
  );
  if (hasPhoto && !allRoutes.length) {
    throw new Error(
      "Looking at photos, PDFs or tool screenshots needs a Gemini or Vertex AI route. Check your provider selection and keys in Settings.",
    );
  }
  let lastError: unknown = null;
  const skipModels = new Set<string>();
  // About what a provider's per-minute token window has to fit for this call: the
  // messages, the calls in them and the palette (quota.tokensFirst asks routes that
  // said they can't fit it last).
  const promptChars =
    convo.reduce(
      (n, m) =>
        n + (m.content?.length ?? 0) + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0),
      0,
    ) + (tools.length ? JSON.stringify(tools).length : 0);

  // A per-minute limit benches its route for seconds, not minutes, so when every
  // route is out only briefly the right answer is ONE short wait — not "I've used
  // up the free quota" over a ceiling that resets in 8s. Usually that happens after
  // a pass has just failed, so the wait may come before any pass or after the first.
  const usableNow = () =>
    allRoutes.filter((route) => quota.usable(route) && !skipModels.has(route.model));
  let waited = false;
  for (let pass = 0; pass < 3; pass++) {
    let routes = usableNow();
    if (!routes.length && !waited) {
      const wait = Math.min(...allRoutes.map((r) => quota.readyIn(r)));
      if (Number.isFinite(wait) && wait <= SHORT_WAIT_MS) {
        waited = true;
        await sleep(wait + 250, opts?.signal);
        routes = usableNow();
      }
    }
    if (!routes.length) break;
    const reply = await tryRoutes(quota.tokensFirst(routes, promptChars));
    if (reply) return reply;
  }
  throw exhausted(cfg, allRoutes, lastError);

  /**
   * Ask the routes in order, never waiting on one slow or failed request alone: when the
   * request in flight hasn't answered within HEDGE_AFTER_MS, the next model is asked
   * alongside it, and when one fails the next is started at once. At most two in flight;
   * the first answer wins and cancels the other. A slow route used to hold every phone
   * command for its whole latency (gemma-4-31b: 16.6s and 25.7s on chat turns,
   * 2026-09-26). And with Gemini overloaded a photo question took 58s (2026-11-30): the
   * first route's 503 left the turn waiting out a hung hedge's 30s timeout, then the
   * hedge's model, whose failure was never recorded, and a 503'd model's other key were
   * each asked again.
   */
  async function tryRoutes(routes: quota.Route[]): Promise<LLMReply | null> {
    type Flight = { route: quota.Route; ctl: AbortController; started: number };
    type Settled = { flight: Flight } & (
      { ok: true; reply: LLMReply } | { ok: false; err: unknown }
    );
    const queue = [...routes];
    const flying = new Map<Flight, Promise<Settled>>();
    // Overloaded or unreachable this pass: that's the model, not the key, so its other keys
    // wait for the next pass rather than being asked now.
    const downThisPass = new Set<string>();
    // The next route to ask: not ruled out, and beside a flight, not that flight's model.
    const take = (): quota.Route | undefined => {
      const busy = new Set([...flying.keys()].map((f) => f.route.model));
      const i = queue.findIndex(
        (r) =>
          !skipModels.has(r.model) &&
          !downThisPass.has(r.model) &&
          !busy.has(r.model) &&
          quota.usable(r),
      );
      return i < 0 ? undefined : queue.splice(i, 1)[0];
    };
    const launch = (route: quota.Route) => {
      const flight: Flight = { route, ctl: linkedAbort(opts?.signal), started: Date.now() };
      flying.set(
        flight,
        ask(route, flight.ctl.signal).then((s): Settled => ({ ...s, flight })),
      );
    };
    const cancelAll = () => {
      for (const f of flying.keys()) f.ctl.abort();
    };

    const first = take();
    if (!first) return null;
    launch(first);
    // Open the next host in line while the first request is out, so a failover (a 429 or
    // 503 answers in well under a second) or the hedge doesn't start with a handshake.
    warmRoutes(
      cfg,
      [first, ...queue.filter((r) => !skipModels.has(r.model) && quota.usable(r))],
      2,
    );
    let canHedge = !opts?.longWrite;
    let fatal: { err: unknown } | null = null;
    while (flying.size) {
      const lone = flying.size === 1 && canHedge ? [...flying.keys()][0]! : undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slow = lone
        ? new Promise<null>((r) => {
            timer = setTimeout(() => r(null), HEDGE_AFTER_MS - (Date.now() - lone.started));
          })
        : null;
      const settled = await Promise.race([...flying.values(), ...(slow ? [slow] : [])]);
      clearTimeout(timer);
      if (!settled) {
        const hedge = take();
        if (!hedge) {
          canHedge = false;
          continue;
        }
        opts?.onRouteEvent?.("hedge");
        console.info(
          `[route] ${lone!.route.provider}/${lone!.route.model} slow (>${HEDGE_AFTER_MS}ms) — also asking ${hedge.provider}/${hedge.model}`,
        );
        launch(hedge);
        continue;
      }
      flying.delete(settled.flight);
      if (settled.ok) {
        const { route, started } = settled.flight;
        for (const loser of flying.keys()) {
          // Said now: the turn's timing line is written before a cancelled request settles.
          const waited = ((Date.now() - loser.started) / 1000).toFixed(1);
          opts?.onAttempt?.(`${loser.route.model} no answer, cancelled at ${waited}s`);
          loser.ctl.abort();
          // Asked first and still waiting: it earns "slow" (it gets no sample of its own).
          if (!opts?.longWrite && loser.started < started)
            noteLatency(loser.route, Math.max(Date.now() - loser.started, SLOW_ROUTE_MS + 1));
        }
        if (!opts?.longWrite) noteLatency(route, Date.now() - started);
        reportAnswer(route, first, Date.now() - started);
        opts?.onAnswered?.(`${route.provider}/${route.model}`);
        return settled.reply;
      }
      // The user cancelled — failing over would answer a question nobody asked.
      if (opts?.signal?.aborted) {
        cancelAll();
        throw settled.err;
      }
      try {
        failed(settled.flight.route, settled.err, downThisPass);
      } catch (err) {
        // Not one to replay against other models: ask nothing new, but a request already
        // in flight may still answer (a hedge's 402 mustn't end a turn Gemini answers).
        fatal ??= { err };
        canHedge = false;
        continue;
      }
      if (!fatal) {
        const next = take();
        if (next) launch(next);
      }
    }
    if (fatal) throw fatal.err;
    return null;
  }

  /** One request failed: rule out what another model would do better than. Throws when the
   *  failure isn't one the ladder can route around. */
  function failed(route: quota.Route, err: unknown, downThisPass: Set<string>): void {
    lastError = err;
    // This model can't do tool calls (Gemma on the Gemini API, some pooled
    // models). Remember it so action turns route past it from now on, and try
    // the next model rather than failing the turn over it.
    if (tools.length && rejectsTools(err)) {
      markNoTools(route.provider, route.model);
      skipModels.add(route.model);
      return;
    }
    // Any other 400 is usually THIS model's reply failing to parse — Groq answers a
    // tool call it can't read with 400 `tool_use_failed` — not a request no model
    // could serve. The native operator ladder learned that on 2026-09-25; in chat it
    // still ended turns with "I hit an error: Groq 400" (2026-09-26, three times in
    // an evening). Try the next model this turn, without benching this one. Not Google's
    // 400 for an expired key: no request works with that, so it is parked like a 401.
    if (err instanceof ProviderError && err.status === 400 && !isKeyRejected(err)) {
      skipModels.add(route.model);
      return;
    }
    // A failure the ladder can't route around is the caller's problem, not a reason
    // to replay it against every other model.
    if (!isRetryable(err)) throw err;
    if (benchRoute(route, err)) skipModels.add(route.model);
    const status = err instanceof ProviderError ? err.status : 0;
    if (status === 0 || status >= 500) downThisPass.add(route.model);
  }

  function reportAnswer(route: quota.Route, first: quota.Route, ms: number): void {
    rejectedKeys.delete(routeKey(route));
    // A chat turn's latency was invisible: a phone command sometimes sat 27–34s before
    // its task started (2026-09-26), with no log saying which route took that long.
    console.info(
      `[route] ${route.provider}/${route.model} answered (${requestedClass}) in ${ms}ms` +
        (route === first ? "" : ` — ${first.provider}/${first.model} was slow or failed`),
    );
    // The preferred route silently failed and we're answering on a different
    // one — say so now rather than only when everything fails, so a
    // misconfigured primary can't hide behind a fallback that happens to work
    // (exactly what masked the Vertex model/region bug).
    //
    // Only a genuine MODEL change is worth reporting. Falling to route 1 can also
    // just be the next key for the same model, which is invisible by design —
    // announcing "Switched to groq/<same model>" reads as a bug, and it would fire
    // even with switching turned off, where the whole promise is that the model
    // never changes.
    // Compare against the PREFERRED route, not the head of the quota-filtered
    // list: once the preferred one is benched it is no longer routes[0], so
    // `index > 0` was false and the notice went silent for the whole bench
    // window — exactly the silent fallback this is here to surface.
    const head = allRoutes[0]!;
    if (route.model === head.model && route.provider === head.provider) return;
    opts?.onRouteEvent?.("fallback");
    // lastError is null when the preferred route never ran this turn because
    // quota had already benched it — say that instead of printing "null".
    const why = lastError
      ? String((lastError as Error)?.message ?? lastError)
      : route !== first
        ? `${first.provider}/${first.model} was slow`
        : `${head.provider}/${head.model} is benched`;
    onFallback?.(
      `Switched to ${route.provider}/${route.model} for this reply: ` + why.slice(0, 150),
    );
  }

  /** One request to one route, reported as it settles (AskOpts.onAttempt). */
  function ask(
    route: quota.Route,
    signal: AbortSignal,
  ): Promise<{ ok: true; reply: LLMReply } | { ok: false; err: unknown }> {
    opts?.onRouteEvent?.("request");
    markWarm(cfg, route);
    const at = Date.now();
    const said = (outcome: string) =>
      opts?.onAttempt?.(`${route.model} ${outcome} ${((Date.now() - at) / 1000).toFixed(1)}s`);
    return providerFor(cfg, route.provider)
      .chat(convo, tools, {
        ...opts,
        model: route.model,
        keyIndex: route.keyIndex,
        signal,
        ...(thinking ? { thinking } : {}),
      })
      .then(
        (reply) => {
          said(reply.toolCalls.length || reply.text.trim() ? "ok" : "empty");
          return { ok: true as const, reply };
        },
        (err: unknown) => {
          // A cancelled request was reported when it was cancelled (or the user hung up).
          if (!signal.aborted) said(attemptError(err));
          return { ok: false as const, err };
        },
      );
  }
}

/** When a chat call hasn't answered by then, a second model is asked in parallel. Typical
 *  turns answer in 1.5–2.5s (measured 2026-09-26). */
const HEDGE_AFTER_MS = 6_000;

/** An AbortController that also aborts when `parent` does. */
function linkedAbort(parent?: AbortSignal): AbortController {
  const ctl = new AbortController();
  if (parent?.aborted) ctl.abort();
  else parent?.addEventListener("abort", () => ctl.abort(), { once: true });
  return ctl;
}

/** A 400 saying this MODEL can't do tool/function calling. Marking is permanent, so
 *  it needs the "not supported/enabled" wording: a 400 that merely mentions tools
 *  (a bad schema, Gemini's "function call turn must follow a user turn") is about
 *  this one request, and once benched Gemini 3.6/3.5-flash from every action turn. */
export function rejectsTools(err: unknown): boolean {
  if (!(err instanceof ProviderError) || err.status !== 400) return false;
  const d = (err.detail || err.message || "").toLowerCase();
  const aboutTools = /tool|function.?call/.test(d);
  return (
    aboutTools && /not (?:supported|enabled|available)|does ?n[o']t support|unsupported/.test(d)
  );
}

/** Longest a turn will wait for a briefly-benched route before calling it spent. */
const SHORT_WAIT_MS = 15_000;

/** Answer latency per provider/model, recent turns only. Every phone command waits for a
 *  chat turn before its task can start, and on 2026-09-26 gemma-4-31b took 16.6s for one
 *  while the next route answers in ~2s — so a route slow lately is tried after the others
 *  (quality order kept among the rest; it still answers if they all fail). Remembered an hour. */
const recentLatency = new Map<string, { ms: number; at: number }>();
const SLOW_ROUTE_MS = 8_000;
const LATENCY_MEMORY_MS = 60 * 60_000;
const latencyKey = (r: quota.Route) => `${r.provider}/${r.model}`;

export function noteLatency(route: quota.Route, ms: number, now = Date.now()): void {
  const prev = recentLatency.get(latencyKey(route));
  const fresh = prev && now - prev.at < LATENCY_MEMORY_MS;
  recentLatency.set(latencyKey(route), { ms: fresh ? (prev.ms + ms) / 2 : ms, at: now });
}

function slowLately(route: quota.Route, now: number): boolean {
  const e = recentLatency.get(latencyKey(route));
  return !!e && now - e.at < LATENCY_MEMORY_MS && e.ms > SLOW_ROUTE_MS;
}

/** The ladder with routes that were slow lately moved behind the rest (stable otherwise).
 *  Which routes were slow is read here; the order is `routing/ladder.rs` `fast_first`. */
export function fastFirst<T extends quota.Route>(routes: T[], now = Date.now()): T[] {
  const slow = routes.map((r) => slowLately(r, now));
  // The usual turn: nothing slow lately, nothing to reorder, no core call.
  if (!slow.includes(true)) return [...routes];
  return coreCall<number[]>("routing.fast_first", slow).map((i) => routes[i]!);
}

export function resetLatency(): void {
  recentLatency.clear();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}
