/**
 * HTTP info-tools — the tools that are pure network calls and port straight from
 * Python with no platform (Kotlin) dependency. They run identically on phone and
 * desktop, the only difference being the transport (see ./httpClient: Tauri HTTP
 * plugin on-device, global fetch in the preview).
 *
 * Port references (under `reference/python-backend-spec/`):
 *   getWeather    ← weather.py:forecast_summary
 *   getNews       ← news.py:get_headlines
 *   webSearch     ← llm/groq_bridge.py:web_answer + gemini_bridge.py grounding
 *   findPlaces    ← places.py:find_nearby (OpenStreetMap Overpass)
 *   getDirections ← places.py:directions (Nominatim geocode + OSRM routing)
 *   makeQrCode    ← actions/__init__.py qr_code
 *
 * Location comes from ./location (LocationService); the Gemini key (web search) comes
 * from the brain config. Both arrive via the dispatch context below.
 */

import type { ToolResult } from "../types";
import type { BrainConfig } from "../config";
import { getJson, getText, postJson, resilientFetch, isOffline } from "./httpClient";
import { geocode, type LocationService } from "./location";
import { tempUnit, windUnit, wmo } from "../wmoCodes";
import { coreCall } from "../core";
import { liveModelId } from "../modelRemap";
import * as quota from "../quota";

/** Swap in a single clear message when the device has no connectivity at all —
 *  otherwise keep the tool's own (already user-facing) failure summary. */
function offlineOr(fallback: string): string {
  return isOffline() ? "You're offline, sir — I can't reach the internet right now." : fallback;
}

/** What the HTTP tools need beyond their call args. Built by tools/dispatch.ts. */
export interface HttpToolCtx {
  config: BrainConfig;
  location: LocationService;
}

// ───────────────────────────── Weather (Open-Meteo) ─────────────────────────────

function condText(code: unknown): string {
  return wmo(code)[0];
}

interface OpenMeteo {
  current?: {
    temperature_2m?: number;
    relative_humidity_2m?: number;
    weather_code?: number;
    wind_speed_10m?: number;
    apparent_temperature?: number;
    time?: string;
  };
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_probability_max?: number[];
  };
}

export async function getWeather(ctx: HttpToolCtx): Promise<ToolResult> {
  const loc = await ctx.location.coords();
  if (!loc) {
    return {
      ok: false,
      summary:
        "I don't know where you are yet, sir — allow location access or pin a place, and try again.",
    };
  }
  const days = 3;
  const unit = windUnit();
  const deg = tempUnit();
  const url =
    "https://api.open-meteo.com/v1/forecast?" +
    new URLSearchParams({
      latitude: String(loc.lat),
      longitude: String(loc.lon),
      current:
        "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,apparent_temperature",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
      forecast_days: String(days),
      timezone: "auto",
      wind_speed_unit: unit.param,
      temperature_unit: deg.param,
    }).toString();

  let data: OpenMeteo;
  try {
    data = await getJson<OpenMeteo>(url, { timeoutMs: 8000 });
  } catch {
    return { ok: false, summary: offlineOr("I couldn't fetch the weather just now, sir.") };
  }

  const cur = data.current ?? {};
  const cond = condText(cur.weather_code);
  // Day labels come from the forecast's own dates (the location's, timezone=auto). Read
  // at local noon: a bare "2026-12-03" parses as UTC midnight, which west of UTC is the
  // day before, so the third day was named a day early. The phrasing is Rust
  // (core/src/info/weather.rs); the Date/locale work stays here.
  const daily = data.daily ?? {};
  const dTime = daily.time ?? [];
  const summary = coreCall<string | null>("info.weather_summary", data, {
    place: loc.place,
    tempLabel: deg.label,
    windLabel: unit.label,
    currentCondition: cond,
    dailyConditions: dTime.map((_, i) => condText(daily.weather_code?.[i])),
    weekdays: dTime.map((day) =>
      new Date(`${day}T12:00`).toLocaleDateString(undefined, { weekday: "long" }),
    ),
    days,
  });
  if (!summary) {
    return { ok: false, summary: "I couldn't read the forecast just now, sir." };
  }
  return {
    ok: true,
    summary,
    data: { location: loc.place, temp: cur.temperature_2m, condition: cond },
  };
}

// ───────────────────────────── News (Google News RSS) ───────────────────────────

/** The Google News feed for a topic, in the phone's English edition (Rust:
 *  core/src/info/news.rs; the region comes from `Intl.Locale`, which stays here). */
export function newsFeedUrl(
  topic: string,
  locale: string = globalThis.navigator?.language ?? "",
): string {
  let region: string | undefined;
  try {
    region = new Intl.Locale(locale).region;
  } catch {
    // empty or malformed locale → the US edition
  }
  return coreCall<string>("info.news_feed_url", topic ?? "", region ?? null);
}

export async function getNews(topic: string): Promise<ToolResult> {
  let xml: string;
  try {
    xml = await getText(newsFeedUrl(topic), { timeoutMs: 9000 });
  } catch {
    return { ok: false, summary: offlineOr("I couldn't fetch the news just now, sir.") };
  }
  // The RSS is read in the core (a lenient scanner, so no DOMParser is needed).
  return coreCall<ToolResult>("info.news_result", topic ?? "", xml);
}

// ─────────────────────── Reading a web page (research without a PC) ──────────────
// The desktop's research agent reads sources in a headless Chromium. An Android app
// can't drive one, so the phone fetches the page (the Tauri HTTP plugin: no CORS) and
// keeps its text. Pages that only render with JavaScript come back near-empty — the
// model then falls back on its search results.

/** Hosts on this phone or its network: never fetched (a page told to read them could
 *  pull the router's admin page into the conversation). Takes a `URL.hostname`. The
 *  rules (and their known gaps) live in core/src/info/host.rs. */
export function isPrivateHost(host: string): boolean {
  return coreCall<boolean>("info.is_private_host", host);
}

/** The readable text of an HTML page: its main content when it marks it, without scripts,
 *  styles, form controls and site chrome (core/src/info/html.rs). */
export function pageText(html: string): { title: string; text: string } {
  return coreCall<{ title: string; text: string }>("info.page_text", html);
}

/** How long a page may take in all (redirects, headers and body), and how much of it is
 *  read: the model gets 6000 characters of text. */
const PAGE_MS = 20_000;
const PAGE_BYTES = 2_000_000;

export async function readWebPage(url: string): Promise<ToolResult> {
  let u: URL;
  try {
    u = new URL((url ?? "").trim());
  } catch {
    return { ok: false, summary: "That isn't a web address I can open, sir." };
  }
  const publicUrl = (page: URL) =>
    coreCall<boolean>(
      "info.is_public_url",
      page.protocol,
      page.hostname,
      page.username,
      page.password,
      page.port,
    );
  if (!publicUrl(u)) {
    return { ok: false, summary: "I only read public web pages, sir." };
  }
  let html: string;
  try {
    // Check redirects ourselves: a public source must not redirect this reader to
    // the phone's private network. Native HTTP otherwise follows them implicitly.
    const deadline = Date.now() + PAGE_MS;
    for (let hop = 0; ; hop++) {
      if (!publicUrl(u)) return { ok: false, summary: "I only read public web pages, sir." };
      const response = await resilientFetch(
        u.href,
        {
          redirect: "manual",
          credentials: "omit",
          maxRedirections: 0,
          headers: {
            Accept: "text/html,application/xhtml+xml,text/plain",
            "User-Agent": "JarvisAndroid/2.5 (public source reader)",
          },
        } as RequestInit,
        Math.max(1, deadline - Date.now()),
        PAGE_BYTES,
      );
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (hop >= 5 || Date.now() >= deadline) throw new Error("Too many page redirects.");
        const next = response.headers.get("location");
        if (!next) throw new Error("Page redirected without an address.");
        u = new URL(next, u);
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      html = await response.text();
      break;
    }
  } catch (err) {
    return { ok: false, summary: offlineOr(`I couldn't open ${u.hostname} (${String(err)}).`) };
  }
  const { title, text } = pageText(html);
  return coreCall<ToolResult>("info.page_reading", title, text, u.hostname, u.href);
}

// ─────────────────────── Web search (Gemini Google-Search grounding) ─────────────

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

/**
 * The Gemini models whose Google Search grounding is on the FREE tier ("Free of charge,
 * up to 500 RPD", shared between the two). Every 3.x model says "Not available" there
 * (ai.google.dev pricing, checked 2026-09-27). Search used to ground with the user's own
 * model whenever it was a Gemini one — a 3.x model by default — so it failed for every
 * free key set to Gemini, and the ranker's grounded estimate never once succeeded.
 */
export const GROUNDING_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];

export async function webSearch(query: string, ctx: HttpToolCtx): Promise<ToolResult> {
  const q = (query ?? "").trim();
  if (!q) return { ok: false, summary: "What should I look up, sir?" };
  // Gemini grounding first; Tavily, then Keenable, only when it can't answer
  // (no key, every key rate-limited — it shares the quota chat and phone tasks
  // spend — or empty).
  const grounded = await geminiSearch(q, ctx);
  if (grounded.ok) return grounded;
  const names: string[] = [];
  const whys: string[] = [];
  for (const [name, keys, search] of [
    ["Tavily", ctx.config.keys.tavily, tavilySearch],
    ["Keenable", ctx.config.keys.keenable, keenableSearch],
  ] as const) {
    if (!keys?.length) continue;
    const backup = await search(q, keys);
    if (backup.ok) return backup;
    names.push(name);
    whys.push(backup.summary);
  }
  if (!names.length) return grounded;
  const backups = names.length > 1 ? "backups" : "backup";
  return {
    ok: false,
    summary: `${grounded.summary} The ${names.join(" and ")} ${backups} failed too (${whys.join("; ")}).`,
  };
}

/** Each key in turn: an error moves to the next key, any reply ends the walk. */
async function eachKey(
  keys: string[],
  search: (key: string) => Promise<ToolResult>,
): Promise<ToolResult> {
  let lastErr = "";
  for (const key of keys) {
    try {
      return await search(key);
    } catch (err) {
      lastErr = String(err);
    }
  }
  return { ok: false, summary: lastErr || "no key" };
}

function tavilySearch(q: string, keys: string[]): Promise<ToolResult> {
  return eachKey(keys, async (key) => {
    const json = await postJson<TavilyResponse>(
      "https://api.tavily.com/search",
      JSON.stringify({ query: q, search_depth: "basic", max_results: 5, include_answer: true }),
      {
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        timeoutMs: 15000,
      },
    );
    // Its own answer, then the top snippets; "no results" ends the walk (core/src/info/search.rs).
    return coreCall<ToolResult>("info.tavily_result", json);
  });
}

interface TavilyResponse {
  answer?: string;
  results?: Array<{ title?: string; url?: string; content?: string }>;
}

function keenableSearch(q: string, keys: string[]): Promise<ToolResult> {
  return eachKey(keys, async (key) => {
    const json = await postJson<KeenableResponse>(
      "https://api.keenable.ai/v1/search",
      JSON.stringify({ query: q, max_results: 5 }),
      {
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": key,
          "X-Keenable-Title": "JARVIS",
        },
        timeoutMs: 15000,
      },
    );
    // The top three snippets, read as Tavily's are (core/src/info/search.rs).
    return coreCall<ToolResult>("info.keenable_result", json);
  });
}

interface KeenableResponse {
  results?: Array<{ title?: string; url?: string; snippet?: string }>;
}

async function geminiSearch(q: string, ctx: HttpToolCtx): Promise<ToolResult> {
  // Grounded search is a one-shot side call, not a chat turn: it walks its own short
  // ladder (both grounding models × every Gemini key) rather than the chat ladder.
  const keys = ctx.config.keys.gemini ?? [];
  if (!keys.length) {
    return {
      ok: false,
      summary:
        "Live web search needs a Gemini key, sir — add one in Settings and I'll pull it straight from the web.",
    };
  }
  const today = new Date().toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const where = (ctx.location.pinnedPlace ?? (await ctx.location.coords())?.place ?? "").trim();
  const systemPrompt = coreCall<string>("info.grounded_system_prompt", today, where);
  const body = (model: string) =>
    JSON.stringify({
      contents: [{ role: "user", parts: [{ text: q }] }],
      system_instruction: { parts: [{ text: systemPrompt }] },
      tools: [{ google_search: {} }],
      // Deliberately NO maxOutputTokens. On 2.5+/3.x models, THINKING tokens are
      // charged against that same ceiling, and a grounded search thinks hard — the
      // 800 this was ported with got spent before a single answer token was written,
      // so the reply came back as a candidate with no parts and finishReason
      // MAX_TOKENS. That is the whole "JARVIS can't web search" bug: the request
      // succeeded, the extraction below found no text, and every search reported "I
      // couldn't find a clear answer". The system instruction already asks for a
      // concise answer.
      //
      // Thinking off, as the Python this is ported from had it
      // (groq_bridge._gemini_thinking_budget): the search is a lookup the chat model
      // asked for, and its thinking was most of its wait, every time. The knob is
      // generation-specific (2.5 takes thinkingBudget, 3.x thinkingLevel, each 400s on
      // the other), so it comes from the same decision chat and the operator use, for
      // the model actually asked (a retired id's replacement may be another generation).
      generationConfig: { temperature: 0.3, ...thinkingOff(model) },
    });
  let json: GeminiGroundedResponse | null = null;
  let lastErr = "";
  search: for (const raw of GROUNDING_MODELS) {
    const model = liveModelId(raw);
    for (const [keyIndex, key] of keys.entries()) {
      // A grounded call is also a call to the model: skip a key the chat ladder already
      // found spent for it rather than paying another 429 to learn the same thing.
      if (!quota.usable({ provider: "gemini", model, keyIndex })) continue;
      try {
        json = await postJson<GeminiGroundedResponse>(
          `${GEMINI_BASE}/models/${model}:generateContent`,
          body(model),
          // Uncapped output means the model may think for a while before answering.
          {
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            timeoutMs: 30000,
          },
        );
        break search;
      } catch (err) {
        lastErr = String(err);
      }
    }
  }
  if (!json) {
    return {
      ok: false,
      summary: offlineOr(
        lastErr
          ? `I couldn't reach the web just now, sir. (${lastErr})`
          : "Web search is rate-limited on every Gemini key right now, sir.",
      ),
    };
  }
  // The answer, or WHY there isn't one, and the deduplicated sources: core/src/info/search.rs.
  return coreCall<ToolResult>("info.grounded_answer", json);
}

/** `generationConfig`'s thinking-off fields for `model` (Rust: `generation_config`). */
function thinkingOff(model: string): Record<string, unknown> {
  return (
    coreCall<Record<string, unknown> | null>("providers.gemini_generation_config", model, {
      disableThinking: true,
    }) ?? {}
  );
}

interface GeminiGroundedResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
    groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> };
  }>;
  promptFeedback?: { blockReason?: string };
}

// ─────────────────────────── Places (OpenStreetMap) ─────────────────────────────

// Category → Overpass filter and label, and the ranking of results, live in
// core/src/info/places.rs (ports of places.py:_CATEGORIES / _SPECIFIC_VENUE_HINTS).

// Independent public Overpass instances: a regional outage or overloaded primary
// must not take nearby places down. Private.coffee is the former Kumi instance.
const OVERPASS_ENDPOINTS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

interface PlaceItem {
  name: string;
  distance: string;
  extra: string;
  dist: number;
}

interface OverpassResp {
  elements?: Array<{
    lat?: number;
    lon?: number;
    center?: { lat?: number; lon?: number };
    tags?: Record<string, string>;
  }>;
  /** Overpass's note on a query it cut short ("runtime error: Query timed out …"). */
  remark?: string;
}

/** Run an Overpass QL query as a GET (no preflight), racing the mirrors. */
async function overpass(queryBody: string): Promise<OverpassResp> {
  const suffix = `?data=${encodeURIComponent(queryBody)}`;
  return Promise.any(
    OVERPASS_ENDPOINTS.map(async (base) => {
      const data = await getJson<OverpassResp>(base + suffix, { timeoutMs: 18000 });
      if (!Array.isArray(data.elements)) throw new Error("Invalid maps response");
      // A mirror that gave up (our [timeout:12], or its memory cap) still answers 200, with
      // no elements and a remark saying so. That isn't "nothing nearby": let another
      // mirror's real answer win, or the search say it couldn't reach the maps.
      if (!data.elements.length && /runtime error|timed out|out of memory/i.test(data.remark ?? ""))
        throw new Error(`Overpass gave up: ${data.remark}`);
      return data;
    }),
  );
}

export async function findPlaces(query: string, ctx: HttpToolCtx): Promise<ToolResult> {
  const loc = await ctx.location.coords();
  if (!loc) {
    return {
      ok: false,
      summary: "I don't know where you are yet, sir — allow location access and try again.",
    };
  }
  const [filt, label] = coreCall<[string, string]>("info.place_category", query ?? "");
  let items: PlaceItem[] = [];
  // Near radius first, then a wider one only if empty (port of the 2-tier search).
  for (const radius of [2000, 9000]) {
    const q = coreCall<string>("info.overpass_query", filt, radius, loc.lat, loc.lon);
    let data: OverpassResp;
    try {
      data = await overpass(q);
    } catch {
      return { ok: false, summary: offlineOr("I couldn't reach the maps service just now, sir.") };
    }
    items = coreCall<PlaceItem[]>("info.rank_places", data, loc.lat, loc.lon);
    if (items.length) break;
  }
  if (!items.length) return { ok: true, summary: `I couldn't find any ${label} near you, sir.` };
  return {
    ok: true,
    summary: coreCall<string>("info.places_summary", label, items),
    data: { items },
  };
}

// ─────────────────────────── Directions (Nominatim + OSRM) ──────────────────────

interface OsrmResp {
  routes?: Array<{ distance?: number; duration?: number }>;
}

export async function getDirections(destination: string, ctx: HttpToolCtx): Promise<ToolResult> {
  const loc = await ctx.location.coords();
  if (!loc) {
    return {
      ok: false,
      summary: "I don't know your current location yet, sir — allow location access and try again.",
    };
  }
  const dest = coreCall<string>("info.strip_geo_question", destination ?? "");
  const target = await geocode(dest, loc.lat, loc.lon).catch(() => null);
  if (!target) return { ok: false, summary: `I couldn't find “${destination}” on the map, sir.` };
  const url = coreCall<string>("info.route_url", loc.lat, loc.lon, target.lat, target.lon);
  let data: OsrmResp;
  try {
    data = await getJson<OsrmResp>(url, { timeoutMs: 10000 });
  } catch {
    return { ok: false, summary: offlineOr("I couldn't reach the routing service just now, sir.") };
  }
  // Distance/duration phrasing, and the no-route answer: core/src/info/places.rs.
  return coreCall<ToolResult>("info.directions_summary", destination ?? "", target.name, data);
}

// ─────────────────────────────── QR code ────────────────────────────────────────

export async function makeQrCode(text: string): Promise<ToolResult> {
  // A QR image URL the HUD can render as <img>; no fetch (so no CORS concern).
  return coreCall<ToolResult>("info.qr_result", text ?? "");
}

// ─────────────────────────────── Image generation ───────────────────────────────

/** Inline image generation — TEXT+IMAGE generateContent. Port of
 *  `llm/gemini_bridge.py:gemini_generate_image` (its Imagen `:predict` branch is
 *  Vertex/ADC-only and was dropped there too, so this is the same single path).
 *  Works off any Gemini key regardless of which model is answering the chat.
 *
 *  A LIST, not the one pinned id it was ported with. `gemini-2.5-flash-image`
 *  answers the very first request of the day with
 *  `Quota exceeded … generate_content_free_tier_requests, limit: 0` — the free tier
 *  allocates that model nothing, so it never worked and no amount of waiting would
 *  make it. The chat model then relayed that 429 in its own words as "I've used up
 *  the free quota", which is why this looked like an exhausted allowance instead of
 *  a model the key can't call at all. Which image model a key can serve keeps
 *  moving (2.5-flash-image retires 2026-10-02), so ask cheapest-first and walk up
 *  rather than betting the feature on one id.
 *  ponytail: no memo of which id won — the rejections are instant, so two wasted
 *  round-trips cost ~1s against a ~10s generation. Cache it if that ever shows up. */
const IMAGE_GEN_MODELS = [
  "gemini-3.1-flash-lite-image",
  "gemini-3.1-flash-image",
  "gemini-2.5-flash-image",
];

interface GeminiInlinePart {
  text?: string;
  inline_data?: { data?: string; mime_type?: string };
  inlineData?: { data?: string; mimeType?: string };
}

/**
 * Why image generation failed, in words that point at the actual remedy. `limit: 0`
 * does NOT mean a spent allowance, it means this key was never given any image quota —
 * so "it should free up shortly" would send the user off to wait for something that
 * will never happen. (core/src/info/image.rs)
 */
export function imageGenFailure(status: number, body: string): string {
  return coreCall<string>("info.image_gen_failure", status, body);
}

export async function generateImage(prompt: string, ctx: HttpToolCtx): Promise<ToolResult> {
  const p = (prompt ?? "").trim();
  if (!p) return { ok: false, summary: "Tell me what image to create, sir." };
  const key = ctx.config.keys.gemini?.[0];
  if (!key) {
    return {
      ok: false,
      summary:
        "Image generation needs a Gemini key, sir — add one in Settings and I'll draw it for you.",
      error: "no_credentials",
    };
  }
  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: p }] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  });

  // resilientFetch rather than postJson: a rejection's STATUS and BODY are the whole
  // signal here (429/limit:0 vs a safety block vs a dead key), and postJson flattens
  // both into one opaque `HTTP 429: …` string.
  let lastStatus = 0;
  let lastBody = "";
  for (const model of IMAGE_GEN_MODELS) {
    let res: Response;
    try {
      res = await resilientFetch(
        `${GEMINI_BASE}/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body,
        },
        45000,
      );
    } catch (err) {
      // Transport, not the model — the next id would fail identically.
      return {
        ok: false,
        summary: offlineOr(`I couldn't generate that image, sir. (${String(err)})`),
      };
    }
    if (!res.ok) {
      // Every image model is its own quota bucket and its own enablement, so a
      // rejection says nothing about the next one. Remember it and move down.
      lastStatus = res.status;
      lastBody = await res.text().catch(() => "");
      continue;
    }
    const json = (await res.json().catch(() => ({}))) as {
      candidates?: Array<{ content?: { parts?: GeminiInlinePart[] } }>;
    };
    // The image and its caption, or "most likely blocked by content filters" when none
    // came back (a retry would be refused identically by every model on the list).
    return coreCall<ToolResult>("info.image_reply", json, p);
  }
  return { ok: false, summary: imageGenFailure(lastStatus, lastBody), error: "image_failed" };
}
