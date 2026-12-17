/**
 * Free-tier quota memory: what just failed, and when it comes back.
 *
 * Mirrors the desktop app's `llm/quota.py` (`aura/jarvis-studio-backend`) — same
 * ladder, same header parsing, same wording — so the two apps behave identically
 * on the same free-tier key. Keep them in sync when either changes.
 *
 * Three ideas, ported from the freellmapi gateway:
 *   1. Groq reports remaining quota on EVERY response via x-ratelimit-* headers,
 *      so we can know a route is spent BEFORE wasting a call on it. (Gemini
 *      publishes none — its ceilings are learned from failures instead.)
 *   2. A failed route is benched on an escalating ladder — 2m, 10m, 1h, a day —
 *      so a genuinely spent daily quota stops eating a fallback slot every turn.
 *      A success clears the ladder.
 *   3. Providers state their real limit in the error body ("Limit 30000"), so we
 *      can learn it rather than rediscover it.
 *
 * State is keyed on a route (provider, model, key index) and persisted, because a
 * 24h bench the app forgets on relaunch is not a bench.
 *
 * The decisions are Rust: `core/src/routing/quota.rs`, on a `QuotaBook` this module
 * holds. This module owns the effects — the clock, storage and its debounce — and
 * passes the book and `Date.now()` in on every call.
 */

import { coreCall } from "./core";
import { makeKV, type KV } from "./memory/store";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const STORAGE_KEY = "jarvis.quota.v1";

/** One concrete way to answer a turn. */
export interface Route {
  provider: string;
  model: string;
  /** Position in the provider's key list. */
  keyIndex: number;
}

/** The Rust `QuotaBook` (benches, ladder steps, header readings, learned limits) as
 *  opaque text: `""` is the empty book. Text rather than an object because it
 *  crosses the bridge on every `usable()`, and a string is far cheaper to ship and
 *  decode there (see `QuotaBook::encode`). */
type QuotaBook = string;

/** A number from (or for) the core: JSON has no NaN/Infinity, so those travel as
 *  `String(n)` and come back through `Number()`. */
type Wire = number | string;
const wire = (n: number): Wire => (Number.isFinite(n) ? n : String(n));

let book: QuotaBook = "";

let kv: KV | null = null;
let dirty = false;
let lastSave = 0;
const SAVE_INTERVAL = 10_000; // debounce: a hint file, not a ledger

function store(): KV {
  if (!kv) kv = makeKV();
  return kv;
}

/** Test seam: swap in a fake KV. */
export function setStorage(next: KV | null): void {
  kv = next;
}

/** A book operation: the answer, and the new book when the call changed it. */
function step<T>(op: string, ...args: unknown[]): T {
  const out = coreCall<{ answer: T; book?: QuotaBook }>(op, book, ...args);
  if (out.book !== undefined) book = out.book;
  return out.answer;
}

const wireRoute = (r: Route) => ({
  provider: r.provider,
  model: r.model,
  keyIndex: wire(r.keyIndex),
});

/** The composite storage key, fields separated by U+001F (model ids contain '/',
 *  ':' and '.'). */
export function routeKey(r: Route): string {
  // Kept in TypeScript (the Rust `route_key` builds the same string): `usable()`
  // needs it per route per turn, and a template string beats a bridge crossing.
  return `${r.provider}\u001f${r.model}\u001f${r.keyIndex}`;
}

// ── Persistence ──────────────────────────────────────────────────────────────

let loaded = false;

/** Restore persisted state the first time anything reads it. Self-triggering
 *  rather than wired into app startup: the brain is imported from several entry
 *  points (chat, the operator, the wake-word listener) and a bench that only
 *  reloads on one of those paths is a bench that sometimes silently isn't one. */
function ensureLoaded(): void {
  if (loaded) return;
  load();
}

/** Replace memory with the stored record (re-validated in Rust: this is
 *  user-writable storage, and a malformed record degrades to "no memory"). */
export function load(): void {
  loaded = true;
  let raw: string | null;
  try {
    raw = store().get(STORAGE_KEY);
  } catch {
    book = "";
    return;
  }
  book = coreCall("routing.quota_load", raw ? String(raw) : null, Date.now());
}

/** Write benches out, debounced. Header observations are deliberately NOT
 *  persisted: they describe a minute-scale window that is stale by the next
 *  launch, and a stale "remaining: 0" would strand a perfectly healthy route. */
export function save(force = false): void {
  if (!dirty && !force) return;
  const now = Date.now();
  if (!force && now - lastSave < SAVE_INTERVAL) return;
  const record = coreCall<string>("routing.quota_persisted", book, now);
  try {
    store().set(STORAGE_KEY, record);
    dirty = false;
    lastSave = now;
  } catch {
    /* storage full or blocked — quota memory degrades to this session only */
  }
}

// ── Provider headers ─────────────────────────────────────────────────────────

/** A header value as a number of seconds. Groq sends durations like "7.66s" and
 *  "2m59.56s" in the reset headers, plain integers in the remaining ones. */
export function headerNumber(raw: string | null | undefined): number | null {
  const n = coreCall<Wire | null>("routing.header_number", raw == null ? null : String(raw));
  return n == null ? null : Number(n);
}

type HeaderBag = { get(name: string): string | null };

/**
 * Record what the provider just said about this route's remaining quota.
 *
 * Called on EVERY response, 200 included — a 200 reporting 0 remaining is the
 * whole point: the next turn skips this route instead of spending a 429 to
 * discover it. Providers that publish nothing are a silent no-op.
 */
export function noteResponse(route: Route, status: number, bag?: HeaderBag | null): void {
  if (!bag || typeof bag.get !== "function") return;
  const read = (name: string): string | null => {
    const value = bag.get(name);
    return value == null ? null : String(value);
  };
  const headers = {
    remainingRequests: read("x-ratelimit-remaining-requests"),
    resetRequests: read("x-ratelimit-reset-requests"),
    remainingTokens: read("x-ratelimit-remaining-tokens"),
    resetTokens: read("x-ratelimit-reset-tokens"),
    retryAfter: read("retry-after"),
  };
  const mustSave = step<boolean>(
    "routing.quota_note_response",
    wireRoute(route),
    wire(status),
    headers,
    Date.now(),
  );
  if (mustSave) dirty = true;
}

// ── Learned limits ───────────────────────────────────────────────────────────

/**
 * Pull a provider-stated ceiling out of an error body. Groq 413s read: "Request
 * too large ... on tokens per minute (TPM): Limit 30000, Requested 33476".
 * Returns null unless BOTH a number and a confident axis are present — guessing
 * the axis would record the wrong ceiling and mis-gate every later request.
 */
export function parseLimit(message?: string | null): { kind: string; limit: number } | null {
  return coreCall("routing.parse_limit", message ? String(message) : null);
}

/** Record a stated ceiling, but only when it makes us MORE conservative: hitting
 *  a limit proves our previous belief was too high, never too low. */
export function learnLimit(
  route: Route,
  message?: string | null,
): { kind: string; limit: number } | null {
  const learned = step<{ kind: string; limit: number } | null>(
    "routing.quota_learn_limit",
    wireRoute(route),
    message ? String(message) : null,
  );
  if (learned) dirty = true;
  return learned;
}

export function learnedLimits(route: Route): Record<string, number> {
  const pairs = coreCall<Array<[string, number]>>(
    "routing.quota_learned_limits",
    book,
    wireRoute(route),
  );
  return Object.fromEntries(pairs);
}

// ── Benching ─────────────────────────────────────────────────────────────────

export interface BenchOpts {
  /** The provider's own requested wait, in ms. Honoured as a FLOOR. */
  retryAfterMs?: number | null;
  /** False for failures carrying no quota information (timeout, 5xx, transport).
   *  Those get the short fixed bench and never advance the ladder. */
  quotaSignal?: boolean;
  /** Force a specific bench, for failures the ladder's reasoning doesn't fit
   *  (a rejected key, a model that no longer exists). */
  durationMs?: number;
  /** The quota window the provider named (errorClass.limitWindow). "minute" gets a
   *  seconds-long bench off the provider's own wait and never advances the ladder. */
  window?: "minute" | "day" | null;
}

/** Take a route out of rotation. Returns the bench length in ms. Per-minute limits
 *  wait what the provider asked (2–65s); quota failures climb 2m → 10m → 1h → a
 *  day; failures with no quota signal climb 20s → 2m → 10m (see quota.rs). */
export function bench(route: Route, opts: BenchOpts = {}): number {
  ensureLoaded();
  const { retryAfterMs, durationMs } = opts;
  const ms = step<Wire>(
    "routing.quota_bench",
    wireRoute(route),
    {
      ...opts,
      retryAfterMs: retryAfterMs == null ? retryAfterMs : wire(retryAfterMs),
      durationMs: durationMs == null ? durationMs : wire(durationMs),
    },
    Date.now(),
  );
  dirty = true;
  save();
  return Number(ms);
}

/** A served request proves the route is alive: drop its bench and reset the
 *  ladder, so the next failure starts at 2 minutes rather than inheriting steps.
 *  Header observations survive (a 200 can report zero left). */
export function onSuccess(route: Route): void {
  const had = step<boolean>("routing.quota_on_success", wireRoute(route));
  if (had) {
    dirty = true;
    save();
  }
}

/** `usable()` for every route the book mentions, at one instant (Rust decides it). */
let view: { book: QuotaBook; now: number; blocked: Set<string>; tidy: Set<string> } | null = null;

/** False when we already know this route will fail.
 *
 *  Called per route per turn, so it doesn't ship the book once per route: one core
 *  call answers for every route at this instant, and holds until the book or the
 *  clock changes. A route whose answer would also forget an expired entry still
 *  goes through `quota_usable`, so the book changes exactly as it always has. */
export function usable(route: Route): boolean {
  ensureLoaded();
  const now = Date.now();
  if (!view || view.book !== book || view.now !== now) {
    const answer = coreCall<{ blocked: string[]; tidy: string[] }>(
      "routing.quota_usable_view",
      book,
      now,
    );
    view = { book, now, blocked: new Set(answer.blocked), tidy: new Set(answer.tidy) };
  }
  const key = routeKey(route);
  if (view.tidy.has(key)) return step("routing.quota_usable", wireRoute(route), now);
  return !view.blocked.has(key);
}

/** Ms until this route is usable again; 0 when it already is. */
export function cooldownRemaining(route: Route): number {
  return Number(
    coreCall<Wire>("routing.quota_cooldown_remaining", book, wireRoute(route), Date.now()),
  );
}

/** Ms until this route can be tried again — its bench, or a provider header that
 *  said nothing is left until a reset. 0 when it's usable now. */
export function readyIn(route: Route): number {
  ensureLoaded();
  return Number(coreCall<Wire>("routing.quota_ready_in", book, wireRoute(route), Date.now()));
}

/**
 * `routes` in the order to try them for a prompt of `promptChars` characters: a route whose
 * provider said its per-minute token window can't fit it this minute (Groq's
 * `x-ratelimit-remaining-tokens`) goes after the rest, which keep their order, and so does a
 * model whose learned per-minute ceiling (a 413's "Limit N", `learnLimit`) is smaller than
 * the prompt. Nothing is dropped: the size is a rough estimate. Rust: `QuotaBook::tokens_first`.
 */
export function tokensFirst<R extends Route>(routes: R[], promptChars: number): R[] {
  ensureLoaded();
  if (routes.length < 2 || !book) return routes; // nothing to reorder, or nothing known
  const order = coreCall<number[]>(
    "routing.quota_tokens_first",
    book,
    routes.map(wireRoute),
    promptChars,
    Date.now(),
  );
  return order.map((i) => routes[i]!);
}

/** Ms until the FIRST benched route returns, or null when nothing is benched. */
export function soonestReset(): number | null {
  const ms = coreCall<Wire | null>("routing.quota_soonest_reset", book, Date.now());
  return ms == null ? null : Number(ms);
}

/** A spoken-language ETA. JARVIS talks, so "4 minutes" beats "243000ms". */
export function formatEta(ms: number | null): string {
  return coreCall("routing.format_eta", ms == null ? null : wire(ms));
}

/** The only rate-limit sentence the user should ever see — and only once every
 *  route is genuinely spent, with a real time rather than "give me a moment". */
export function exhaustedMessage(what = "every model I can reach"): string {
  return coreCall("routing.quota_exhausted_message", book, `${what}`, Date.now());
}

/**
 * Drop every bench, storage included — the escape hatch.
 *
 * An escalated bench can park a route for a day off one bad window. Called when
 * the user saves their API keys, which is exactly when they've fixed the cause
 * and shouldn't wait out a quarantine that no longer applies. Learned limits
 * survive: those are facts about the model, not about the key.
 */
export function clear(): void {
  book = coreCall("routing.quota_clear", book);
  dirty = true;
  save(true);
}

/** Diagnostics for Settings / logs. Read-only. */
export function snapshot(): {
  benched: Array<{ route: string; secondsLeft: number }>;
  remaining: Record<string, number>;
  learned: Record<string, Record<string, number>>;
} {
  const snap = coreCall<{
    benched: Array<{ route: string; secondsLeft: Wire }>;
    remaining: Array<[string, Wire]>;
    learned: Array<[string, Array<[string, number]>]>;
  }>("routing.quota_snapshot", book, Date.now());
  return {
    benched: snap.benched.map((b) => ({ route: b.route, secondsLeft: Number(b.secondsLeft) })),
    remaining: Object.fromEntries(snap.remaining.map(([k, n]) => [k, Number(n)])),
    learned: Object.fromEntries(snap.learned.map(([k, slot]) => [k, Object.fromEntries(slot)])),
  };
}

/** Test seam: forget everything in memory (leaves storage alone). */
export function reset(): void {
  book = "";
  dirty = false;
  lastSave = 0;
  // Counts as loaded: a test that reset state does not want it read back in.
  loaded = true;
}
