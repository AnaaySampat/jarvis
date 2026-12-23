/**
 * What worked on this phone, and what JARVIS learned from it (ARCHITECTURE §7): one outcome
 * per finished tool or phone task, taken from its receipt and never from the reply's words.
 * The core's `proof` domain decides what is kept, counted, reordered and learned; this
 * module holds the stores and the clock.
 *
 * Nothing here can stop or change an action: a store that is full, or a core that can't
 * answer, loses the row and nothing else.
 */
import { coreCall } from "./core";
import { makeKV, readJson, writeJson, type KV } from "./memory/store";
import type { ResultStatus } from "./results";
import type { ToolResult } from "./types";

type Cause = "model" | "network" | "screen" | "tool" | "";
export interface Outcome {
  at: number;
  /** The app's name on the home screen, "" for a tool that used none. */
  app: string;
  action: string;
  /** "provider/model" of the model that chose it, or drove the phone; "" for none. */
  route: string;
  status: "verified" | "unconfirmed" | "failed" | "blocked";
  ms: number;
  cause?: Cause;
}
export interface Row {
  app: string;
  action: string;
  tried: number;
  verified: number;
  unconfirmed: number;
  failed: number;
  median_ms: number | null;
  last_at: number;
  line: string;
}
export interface Scorecard {
  rows: Row[];
  tried: number;
  verified: number;
}
/** What the nightly look at failures reads. Codes and names only. */
export interface Failure {
  at: number;
  app: string;
  action: string;
  route: string;
  cause: Cause;
  code: string;
}
export interface Lesson {
  id: string;
  made: number;
  state: "proposed" | "on" | "off";
  kind: "app_note" | "avoid_route";
  app: string;
  action: string;
  route: string;
  issue: string;
  line: string;
  because: number;
}

const LEDGER_KEY = "jarvis_proof_ledger_v1";
const FAILURES_KEY = "jarvis_proof_failures_v1";
const LESSONS_KEY = "jarvis_lessons_v1";
const FAILURE_KEEP_MS = 30 * 86_400_000;
const FAILURES_KEPT = 200;
/** The operator's action, and what every tool a chat model chose counts as for its ladder. */
const PHONE = "phone_task";
const CHAT = "chat";

let kv: KV | undefined;
/** The ledger is read on every turn (the route ladder), so it is parsed once. Only this
 *  module writes it. */
let ledgerCache: Outcome[] | undefined;
let lessonsCache: Lesson[] | undefined;
/** Orders already worked out for the ledger and lessons as they are, by route list. */
const orders = new Map<string, number[]>();
const listeners = new Set<() => void>();

const store = () => (kv ??= makeKV());
const list = <T>(key: string): T[] => {
  const rows = readJson<unknown>(store(), key, []);
  return Array.isArray(rows) ? (rows as T[]).filter((r) => r && typeof r === "object") : [];
};
const ledger = () => (ledgerCache ??= list<Outcome>(LEDGER_KEY));

/** Called after the ledger or the lessons change. Returns the unsubscribe. */
export function subscribeProof(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(): void {
  orders.clear();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* A screen that can't redraw changes nothing here. */
    }
  }
}

/** Forget what this module has in memory (tests). */
export function resetProof(): void {
  kv = undefined;
  ledgerCache = lessonsCache = undefined;
  orders.clear();
}

/**
 * One finished tool. `status` is its receipt's, `route` the model that asked for it. One
 * that the phone operator did (`result.proof`), play_media's fallback too, is a phone task,
 * and its route is the model that drove the phone, never the one that asked for the task.
 */
export function noteTool(
  action: string,
  status: ResultStatus,
  result: Pick<ToolResult, "error" | "proof">,
  ms: number,
  route = "",
): void {
  try {
    const own = result.proof;
    const told = coreCall<{ status: Outcome["status"]; cause: Cause; code: string } | null>(
      "tools.outcome",
      status,
      typeof result.error === "string" ? result.error : "",
      own?.cause ?? null,
    );
    if (!told) return; // Waiting on a notification: not finished.
    const now = Date.now();
    const row: Outcome = {
      at: now,
      app: own?.app ?? "",
      action: own ? PHONE : action,
      route: own ? (own.route ?? "") : action === PHONE ? "" : route,
      status: told.status,
      ms: Math.max(0, Math.round(ms)),
      ...(told.cause ? { cause: told.cause } : {}),
    };
    const next = coreCall<Outcome[]>("proof.note", ledger(), [row], now);
    writeJson(store(), LEDGER_KEY, next);
    ledgerCache = next;
    // A dropped connection teaches nothing about an app or a model.
    if (told.status === "failed" && told.cause !== "network") {
      const { at, app, action, route } = row;
      const code = own?.code || told.code;
      const failure: Failure = { at, app, action, route, cause: told.cause, code };
      writeJson(store(), FAILURES_KEY, [...failures(now), failure].slice(-FAILURES_KEPT));
    }
    changed();
  } catch {
    /* Counting what happened never changes what happened. */
  }
}

/** The failures the nightly look may read. */
export function failures(now = Date.now()): Failure[] {
  return list<Failure>(FAILURES_KEY).filter((f) => f.at > now - FAILURE_KEEP_MS);
}

/** Today ▸ How it’s been going ▸ "What works on this phone". Null when the core can't answer. */
export function scorecard(now = Date.now()): Scorecard | null {
  try {
    return coreCall<Scorecard>("proof.scorecard", ledger(), now);
  } catch {
    return null;
  }
}

/** The app `text` names, of the ones a phone task has been in. */
function appIn(text: string): string {
  const names = new Set(ledger().map((o) => o.app));
  for (const l of lessons()) names.add(l.app);
  names.delete("");
  return names.size ? (coreCall<string | null>("tools.app_named", text, [...names]) ?? "") : "";
}

/** How long phone tasks like this one have taken, when at least three were checked. */
export function usualPhoneTime(goal: string, now = Date.now()): number | null {
  try {
    const app = appIn(goal);
    if (!app) return null;
    return (
      coreCall<{ ms: number; n: number } | null>("proof.usual_time", ledger(), app, PHONE, now)
        ?.ms ?? null
    );
  } catch {
    return null;
  }
}

/**
 * The order to try `routes` in, as indices. Only the ranked stretch at the front can move,
 * and nothing is dropped (`proof.order_routes`). `goal` is a phone task's; without one this
 * is a chat turn, judged on every tool its models chose, since which it will choose isn't
 * known yet.
 */
export function orderRoutes(
  routes: Array<{ id: string; ranked: boolean }>,
  goal?: string,
): number[] {
  const asIs = routes.map((_, i) => i);
  // Nothing learned yet, or a model the user picked at the front: nothing to move.
  if (!ledger().length || !routes[0]?.ranked) return asIs;
  try {
    const app = goal === undefined ? "" : appIn(goal);
    const now = Date.now();
    // The day is in the key because the ledger's 90 days move on without a write.
    const day = Math.floor(now / 86_400_000);
    const key = JSON.stringify([day, goal === undefined, app, routes]);
    const known = orders.get(key);
    if (known) return known;
    const phone = goal !== undefined;
    const avoid = phone
      ? applied(app, PHONE).avoid
      : lessons()
          .filter((l) => l.state === "on" && l.action !== PHONE)
          .flatMap((l) => applied(l.app, l.action).avoid);
    const order = coreCall<number[]>(
      "proof.order_routes",
      routes,
      phone ? ledger() : ledger().map((o) => ({ ...o, action: o.action === PHONE ? PHONE : CHAT })),
      phone ? PHONE : CHAT,
      [...new Set(avoid)],
      now,
    );
    // Never lose a route to a bad answer.
    const whole = order.length === routes.length && new Set(order).size === routes.length;
    if (orders.size >= 32) orders.clear();
    orders.set(key, whole ? order : asIs);
    return orders.get(key)!;
  } catch {
    return asIs;
  }
}

// ── Lessons ──────────────────────────────────────────────────────────────────

/** Proposed ones too: nothing acts on a lesson until its state is "on". */
export function lessons(): Lesson[] {
  return (lessonsCache ??= list<Lesson>(LESSONS_KEY));
}

/** Returns false when the change couldn't be saved; then nothing changed. */
function saveLessons(next: Lesson[]): boolean {
  if (!writeJson(store(), LESSONS_KEY, next)) return false;
  lessonsCache = next;
  changed();
  return true;
}

/** Add what the nightly look proposed. Each waits for the user, whatever it says it is. */
export function addProposed(found: Lesson[]): void {
  const known = new Set(lessons().map((l) => l.id));
  const fresh = found.filter((l) => typeof l?.id === "string" && !known.has(l.id));
  if (fresh.length)
    saveLessons([...lessons(), ...fresh.map((l) => ({ ...l, state: "proposed" as const }))]);
}

export function setLesson(id: string, state: "on" | "off"): boolean {
  return saveLessons(lessons().map((l) => (l.id === id ? { ...l, state } : l)));
}

/** The failures it came from go too: with them still there it would be suggested again. */
export function forgetLesson(id: string): boolean {
  const gone = lessons().find((l) => l.id === id);
  if (!gone || !saveLessons(lessons().filter((l) => l !== gone))) return false;
  const behind = (f: Failure) =>
    f.app === gone.app && f.action === gone.action && (!gone.route || f.route === gone.route);
  writeJson(
    store(),
    FAILURES_KEY,
    failures().filter((f) => !behind(f)),
  );
  return true;
}

function applied(app: string, action: string): { notes: string[]; avoid: string[] } {
  const on = lessons().filter((l) => l.state === "on");
  if (!on.length) return { notes: [], avoid: [] };
  return coreCall("proof.lessons_apply", on, { app, action });
}

/** The notes for the phone operator, by app: native adds the ones for the app on screen. */
export function operatorNotes(): Array<{ app: string; notes: string[] }> {
  try {
    const apps = new Set(
      lessons()
        .filter((l) => l.state === "on" && l.app)
        .map((l) => l.app),
    );
    return [...apps]
      .map((app) => ({ app, notes: applied(app, PHONE).notes }))
      .filter((row) => row.notes.length);
  } catch {
    return [];
  }
}
