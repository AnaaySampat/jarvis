/**
 * The model plan (MASTERPLAN F1): the routes the phone may call on its own, with the app
 * closed, and with no key in them. The phone (ModelPlan.kt) puts each key back in from
 * the Keystore at the moment it sends one request, and only into that provider's host.
 *
 * Same ladder as nativeRoutes (the "dumb" class: a briefing or a digest is one small
 * reply), and the same wire() per provider, so a URL or header change lands in one place.
 * A route is left out when its key can't be told apart from the rest of the request
 * (it shows up anywhere but one auth header) or when it needs a token minted in JS
 * (Vertex with a service account): the phone can't refresh those.
 */

import type { BrainConfig } from "../config";
import type { ModelBench, ModelPlanRoute, ModelPlanState } from "../platform";
import { modelPlanSync } from "../platform";
import { providerFor } from "../providers";
import { readyIn } from "../quota";
import { usableRoutes } from "../routes";

/** Where a key goes in a route the phone sends. Must match ModelPlan.kt. */
export const KEY_PLACEHOLDER = "{key}";

type KeyList = keyof BrainConfig["keys"];

/** Which Keystore secret (configSecrets.ts) and which `cfg.keys` list a route's
 *  provider takes its key from. Vertex on an API key shares Gemini's. */
export function secretFor(provider: string): { secret: string; list: KeyList } | null {
  switch (provider) {
    case "gemini":
    case "vertex":
      return { secret: "geminiKey", list: "gemini" };
    case "groq":
    case "openrouter":
    case "mistral":
    case "nvidia":
      return { secret: `${provider}Key`, list: provider };
    default:
      return null;
  }
}

/** First 16 hex digits of the key's SHA-256 (ModelPlan.fingerprint): lets the phone
 *  find the right key in a multi-key secret, and drop the row once that key changes. */
export async function keyFingerprint(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

/** `headers` with the key swapped for the placeholder in its one auth header, or null
 *  when that isn't the whole story: the key also in the URL or another header, or no
 *  header carrying it the way ModelPlan.kt accepts ("Bearer {key}" / "{key}"). */
export function keylessHeaders(
  url: string,
  headers: Record<string, string>,
  key: string,
): Record<string, string> | null {
  if (!key || url.includes(key)) return null;
  const out: Record<string, string> = {};
  let carried = 0;
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (lower === "authorization" && value === `Bearer ${key}`) {
      out[name] = `Bearer ${KEY_PLACEHOLDER}`;
      carried++;
    } else if (lower === "x-goog-api-key" && value === key) {
      out[name] = KEY_PLACEHOLDER;
      carried++;
    } else if (value.includes(key)) {
      return null;
    } else {
      out[name] = value;
    }
  }
  return carried === 1 ? out : null;
}

/** The keyless plan for `cfg`, best first. `now` for readyAt. */
export async function buildModelPlan(
  cfg: BrainConfig,
  now: number = Date.now(),
): Promise<ModelPlanRoute[]> {
  // A service account's token is minted here and dies within the hour: the phone can't
  // make one, so with one set the Google routes stay app-only.
  const serviceAccount = cfg.tier === "vertex" && !!cfg.vertexServiceAccountJson;
  const out: ModelPlanRoute[] = [];
  for (const r of usableRoutes(cfg, "dumb", false)) {
    const from = secretFor(r.provider);
    if (serviceAccount && from?.list === "gemini") continue;
    const key = from ? cfg.keys[from.list]?.[r.keyIndex] : undefined;
    if (!from || !key) continue;
    try {
      const w = await providerFor(cfg, r.provider).wire(r);
      const headers = keylessHeaders(w.url, w.headers, key);
      if (!headers) continue;
      const wait = readyIn(r);
      out.push({
        provider: r.provider,
        model: w.model,
        keyIndex: r.keyIndex,
        url: w.url,
        headers,
        secret: from.secret,
        fingerprint: await keyFingerprint(key),
        format: w.format,
        ...(w.maxTokensField ? { maxTokensField: w.maxTokensField } : {}),
        ...(w.reasoningEffort ? { reasoningEffort: w.reasoningEffort } : {}),
        readyAt: readyAt(wait, now),
      });
    } catch {
      // A route wire() can't build just stays out.
    }
  }
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PLACE_WAIT_MS = 10_000;

/** The quota table's wait as a wall-clock time the phone can hold to: 0 = ready now;
 *  a route out for good (Infinity) is held a day, and the next sync says again. */
export function readyAt(waitMs: number, now: number): number {
  if (!(waitMs > 0)) return 0;
  return now + (Number.isFinite(waitMs) ? waitMs : DAY_MS);
}

/** Sent when the place couldn't be looked up: the phone keeps the one it has. */
export const KEEP_PLACE = "keep";

/** What a routine briefing fetches weather for: where the user said they are (or the
 *  phone's best guess), rounded to about a kilometre, with their units. "" when no
 *  routine asks for a briefing, so the phone forgets the place. */
export async function briefingPlace(
  cfg: BrainConfig,
  wanted: boolean,
  locate: (pinned?: string) => Promise<{ lat: number; lon: number; place: string } | null>,
  units: () => { temp: string; wind: string },
): Promise<string> {
  if (!wanted) return "";
  // The WebView has about a minute left: a slow lookup gives up rather than hold the
  // plan sync and the digest's arming behind it.
  const at = await Promise.race([
    locate(cfg.pinnedLocation).catch(() => null),
    new Promise<null>((done) => setTimeout(() => done(null), PLACE_WAIT_MS)),
  ]);
  // Lookup failed this time: the phone keeps the place it has.
  if (!at) return KEEP_PLACE;
  const u = units();
  return JSON.stringify({
    lat: Math.round(at.lat * 100) / 100,
    lon: Math.round(at.lon * 100) / 100,
    place: at.place,
    tempUnit: u.temp,
    windUnit: u.wind,
  });
}

let handedOver: () => void = () => {};
const firstHandover = new Promise<void>((done) => (handedOver = done));

/** Resolves once the first sync since JARVIS opened is over, so the waits the phone's own
 *  calls hit are known, or after [ms]. For a request that starts by itself as JARVIS opens:
 *  it goes out about a second before the sync is done (lab run 14). */
export function planHandedOver(ms = 3000): Promise<void> {
  return Promise.race([firstHandover, new Promise<void>((done) => setTimeout(done, ms))]);
}

/** Hand the phone the plan (and the briefing place), and feed the benches its own
 *  calls hit back into the quota table. Null off-device or on no reply. */
export async function syncModelPlan(
  cfg: BrainConfig,
  place: string,
  bench: (b: ModelBench) => void,
): Promise<ModelPlanState | null> {
  try {
    const plan = await buildModelPlan(cfg).catch(() => []);
    const state = await modelPlanSync(plan, place);
    for (const b of state?.benches ?? []) {
      try {
        bench(b);
      } catch {
        // A malformed bench never stops the sync.
      }
    }
    return state;
  } finally {
    handedOver();
  }
}
