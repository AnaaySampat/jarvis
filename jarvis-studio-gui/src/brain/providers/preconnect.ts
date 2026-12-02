/**
 * Open the connection a model call will use before the call needs it.
 *
 * Model calls go through the HTTP plugin's pooled client (`tools/httpClient.ts`,
 * `src-tauri/vendor/tauri-plugin-http/PATCH.md`), which keeps a connection open for
 * about 90 seconds after its last request. A voice assistant is asked something every
 * few minutes, so almost every turn's first call found the pool empty and paid DNS, TCP
 * and a TLS handshake before the model saw a byte: on a phone network, a few hundred
 * milliseconds. The same was true of the second host a turn falls back to (a 429 or 503
 * from the head) or hedges to (the head slower than 6 s).
 *
 * - `warmRoutes` is called by the ladder (`ask.ts`) as a round's first request goes out:
 *   it opens the next host in line, so a failover or hedge finds its connection ready.
 * - `preconnect` warms the head of an everyday turn's ladder. Called when the user starts
 *   speaking or typing, the setup is done by the time the request is.
 *
 * It spends no model quota and sends no credential: one bodiless HEAD to the host's root,
 * which answers 404 and leaves the connection in the pool. Only on the device, where the
 * pool is the plugin's, and at most once per host per {@link REWARM_MS}: a host a model
 * call used within that time counts as warm (`markWarm`).
 */

import type { BrainConfig } from "../config";
import type { Route } from "../quota";
import { usableRoutes } from "../routes";
import { inTauri, resilientFetch } from "../tools/httpClient";
import { providerFor } from "./index";

/** A connection used this recently is still in the pool (reqwest keeps an idle one 90 s). */
const REWARM_MS = 45_000;
/** A warm-up that hasn't connected by then isn't worth holding a request open for. */
const TIMEOUT_MS = 10_000;

const warmedAt = new Map<string, number>();

const originOf = (cfg: BrainConfig, route: Route) => providerFor(cfg, route.provider).origin();

/** A model call to this route is going out now: its host's connection is (or is about to
 *  be) open, so nothing needs to warm it for a while. */
export function markWarm(cfg: BrainConfig, route: Route, now = Date.now()): void {
  if (!inTauri()) return;
  try {
    warmedAt.set(originOf(cfg, route), now);
  } catch {
    /* a provider with no origin has nothing to warm */
  }
}

/**
 * Warm the hosts of `routes`, in order, up to `hosts` of them, skipping one used or warmed
 * lately. Returns the origins it started warming. Never throws and never waits: each
 * HEAD runs on its own and its outcome is ignored.
 */
export function warmRoutes(
  cfg: BrainConfig,
  routes: readonly Route[],
  hosts = 1,
  now = Date.now(),
): string[] {
  if (!inTauri()) return [];
  const origins: string[] = [];
  try {
    for (const route of routes) {
      const origin = originOf(cfg, route);
      if (!origins.includes(origin)) origins.push(origin);
      if (origins.length >= hosts) break;
    }
  } catch {
    return [];
  }
  const started = origins.filter(
    (origin) => now - (warmedAt.get(origin) ?? -Infinity) >= REWARM_MS,
  );
  for (const origin of started) {
    warmedAt.set(origin, now);
    // No headers, no key: nothing that could be billed or rate-limited. The (empty) body
    // is read so the plugin frees the response it holds for it.
    resilientFetch(`${origin}/`, { method: "HEAD" }, TIMEOUT_MS)
      .then((res) => res.arrayBuffer())
      .catch(() => {
        warmedAt.delete(origin); // the next call may try again
      });
  }
  return started;
}

/**
 * Warm the hosts the next chat turn will ask first: an everyday request's ladder, benched
 * routes skipped, the head's host and the next one's. For the UI to call when a request
 * is on its way (the mic opens, the text box is focused). Returns the origins it started.
 */
export function preconnect(cfg: BrainConfig, now = Date.now()): string[] {
  if (!inTauri()) return [];
  let routes: Route[];
  try {
    routes = usableRoutes(cfg, "smart", true);
  } catch {
    return []; // a config the ladder can't plan has nothing to warm
  }
  return warmRoutes(cfg, routes, 2, now);
}

/** Test seam: forget which hosts were warmed. */
export function resetPreconnect(): void {
  warmedAt.clear();
}
