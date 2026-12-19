/**
 * Provider-error classification for the route ladder.
 *
 * Trimmed from the freellmapi gateway's `lib/error-classify.ts` to the classes
 * Groq / Gemini / Vertex actually emit. The distinctions matter because they lead
 * to different recovery:
 *
 *   - a real 429 means the QUOTA is spent → escalating bench, rotate keys
 *   - a timeout or 5xx means the provider is BUSY → short bench, never escalate
 *   - a 401/403/404, or Google's 400 for a bad key, won't fix itself in a cooldown →
 *     park it for the day
 *
 * Collapsing these (which is what a `/429|rate.?limit|.../.test(msg)` catch-all
 * does) escalates a slow answer into a day-long quarantine, and re-tries a dead
 * key every ninety seconds forever.
 *
 * The logic is Rust: `core/src/routing/errors.rs`. This module keeps the
 * `ProviderError` class (an `Error`) and turns a thrown value into the plain facts
 * the classifiers read.
 */

import { coreCall } from "./core";

/** Why a request stopped, as a code the screen can act on; its message is for the user. */
export type StopCode = "task_state_changed" | "no_provider";

/** A request that stopped for a reason the user should see as it is (`code` says which),
 *  so no caller has to recognise it by its wording. */
export class StoppedError extends Error {
  readonly code: StopCode;
  constructor(code: StopCode, message: string) {
    super(message);
    this.name = "StoppedError";
    this.code = code;
  }
}

/** A provider failure with the raw facts the bench decision needs. */
export class ProviderError extends Error {
  /** HTTP status, or 0 when the request never reached the server. */
  readonly status: number;
  /** The provider's own requested wait, in ms, when it sent one. */
  readonly retryAfterMs: number | null;
  /** Raw response body (truncated) — where providers state their real limits. */
  readonly detail: string;

  constructor(
    message: string,
    opts: { status?: number; retryAfterMs?: number | null; detail?: string } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.status = opts.status ?? 0;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.detail = opts.detail ?? message;
  }
}

/** A number for the core: JSON has no NaN/Infinity, so those travel as `String(n)`. */
const wire = (n: number): number | string => (Number.isFinite(n) ? n : String(n));

/** What the classifiers read from a thrown value (`ErrorFacts` in errors.rs). */
export function factsOf(err: unknown) {
  const e = err as { message?: unknown; name?: unknown } | null | undefined;
  const name = e?.name;
  return {
    status: err instanceof ProviderError ? wire(err.status) : 0,
    message: String(e?.message ?? err),
    ...(err instanceof ProviderError ? { detail: `${err.detail}` } : {}),
    ...(typeof name === "string" ? { name } : {}),
  };
}

/**
 * A genuine provider QUOTA signal. Deliberately much narrower than
 * `isRetryable`: timeouts, 5xx and transport failures are all worth retrying
 * elsewhere but say nothing about quota, and only a real quota signal may feed
 * the escalating bench ladder. (413 counts: Groq's "Request too large … TPM".)
 */
export function isRateLimitSignal(err: unknown): boolean {
  return coreCall("routing.is_rate_limit_signal", factsOf(err));
}

/**
 * Which quota WINDOW a rate-limit failure belongs to, or null when the body doesn't
 * say. A per-minute ceiling clears in seconds; a daily one doesn't — treating both
 * alike parked every route for hours after one burst of operator steps (2026-09-23).
 */
export function limitWindow(err: unknown): "minute" | "day" | null {
  return coreCall("routing.limit_window", factsOf(err));
}

/** The provider refused the key itself: 401 or 403, or Gemini's 400 `API_KEY_INVALID`
 *  ("API key not valid" / "API key expired"). Any other 400 is about the request. */
export function isKeyRejected(err: unknown): boolean {
  return coreCall("routing.is_key_rejected", factsOf(err));
}

/** Won't recover within any sane cooldown: a rejected key, or a model this tier
 *  can't reach. Park it for the day and move on — saving keys in Settings clears
 *  the bench, which is the one action that actually fixes these. */
export function isFatalForRoute(err: unknown): boolean {
  return coreCall("routing.is_fatal_for_route", factsOf(err));
}

/** MODEL-level, not key-level: every key on this provider fails a missing model
 *  identically, so the ladder skips its sibling keys instead of burning an
 *  attempt per key on a route that cannot work. */
export function isModelGone(err: unknown): boolean {
  return coreCall("routing.is_model_gone", factsOf(err));
}

/**
 * The replacement model Google names in its own retirement 404, or null
 * ("… is no longer available. Please update your code to use models/<id>").
 * A pinned id that silently dies has bitten this project three times; the error
 * carries the fix, so read it instead of waiting for a human to re-pin a constant.
 */
export function retiredModelReplacement(err: unknown): string | null {
  return coreCall("routing.retired_model_replacement", factsOf(err));
}

/** Worth trying another route at all. False for a client abort — the user
 *  cancelled, so failing over would be answering a question nobody asked. */
export function isRetryable(err: unknown): boolean {
  return coreCall("routing.is_retryable", factsOf(err));
}

/** The caller hung up (AbortSignal). Never a provider's fault, never benched. */
export function isAbort(err: unknown): boolean {
  return coreCall("routing.is_abort", factsOf(err));
}

/** Retry-After as ms. Providers send either a seconds count or, in Google's error
 *  bodies, a `"retryDelay": "42s"` field — check both rather than trust one. */
export function retryAfterMsFrom(
  bag: { get(name: string): string | null } | null | undefined,
  body?: string,
): number | null {
  const raw = bag?.get?.("retry-after");
  const ms = coreCall<number | string | null>(
    "routing.retry_after_ms_from",
    raw ? String(raw) : null,
    body ? String(body) : null,
  );
  return ms == null ? null : Number(ms);
}
