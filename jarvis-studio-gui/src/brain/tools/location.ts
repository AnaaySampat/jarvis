/**
 * Where the user is — the single source of coordinates for weather, places, and the
 * "near me" web-search hint. Mirrors `places.py`'s `_USER` coords cache, but resolves
 * them itself instead of having `main.py` push them in.
 *
 * Resolution order (best first), all best-effort and non-throwing:
 *   1. a PINNED place the user set via `set_my_location` → geocoded (Nominatim),
 *   2. the device GPS (`navigator.geolocation`) — most accurate, short timeout so it
 *      never blocks if the WebView won't grant the permission,
 *   3. IP geolocation over HTTPS (ipwho.is, then ipapi.co) — the Python IP fallback
 *      (`telemetry.get_net_info`) used `http://ip-api.com`, which Android blocks as
 *      cleartext, so we use HTTPS providers instead.
 *
 * The result is cached for the brain's lifetime; pinning/clearing a location resets it.
 */

import { coreCall } from "../core";
import { getJson } from "./httpClient";

export interface Coords {
  lat: number;
  lon: number;
  /** Short human label for the spoken reply / HUD ("Bandra, Mumbai"). */
  place: string;
}

interface GeoResult {
  name: string;
  lat: number;
  lon: number;
}

const NOMINATIM = "https://nominatim.openstreetmap.org";

// The filler-stripping and the Nominatim/IP-reply parsing live in core/src/info/geo.rs
// (ports of places.py:_GEO_FILLER_RE and geocode); the network calls stay here.

export class LocationService {
  private cached: Coords | null = null;
  private pinned: string | null = null;
  private inflight: Promise<Coords | null> | null = null;

  constructor(pinnedPlace?: string) {
    this.pinned = (pinnedPlace ?? "").trim() || null;
  }

  /** Pin an explicit place (overrides auto-detect). Clears the cache to re-resolve. */
  setPinned(place: string): void {
    this.pinned = (place ?? "").trim() || null;
    this.cached = null;
  }

  /** Drop the pin and go back to auto-detect (clears cached coords). */
  clearPinned(): void {
    this.pinned = null;
    this.cached = null;
  }

  /** Remove a manual pin but keep the last GPS/IP fix. */
  unpin(): void {
    this.pinned = null;
  }

  /** Push precise device GPS from the HUD geolocation watcher. */
  setDeviceCoords(lat: number, lon: number, place = ""): void {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (this.pinned) return; // pinned location wins
    this.cached = { lat, lon, place };
  }

  get pinnedPlace(): string | null {
    return this.pinned;
  }

  /** Resolve (and cache) the user's coordinates, or null if every method fails. */
  async coords(): Promise<Coords | null> {
    if (this.cached) return this.cached;
    if (this.inflight) return this.inflight;
    this.inflight = this.resolve().then((c) => {
      this.cached = c;
      this.inflight = null;
      return c;
    });
    return this.inflight;
  }

  private async resolve(): Promise<Coords | null> {
    if (this.pinned) {
      const geo = await geocode(this.pinned).catch(() => null);
      if (geo) return { lat: geo.lat, lon: geo.lon, place: this.pinned };
    }
    const gps = await deviceGps().catch(() => null);
    if (gps) return gps;
    return ipLocate().catch(() => null);
  }
}

/** Best-effort device GPS with a short timeout; null if unavailable/denied. */
function deviceGps(): Promise<Coords | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve(null);
      return;
    }
    let settled = false;
    const done = (v: Coords | null) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    // Hard cap independent of the API's own timeout, so a WebView that silently
    // swallows the permission prompt can't hang the resolver.
    const guard = setTimeout(() => done(null), 4500);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(guard);
        done({ lat: pos.coords.latitude, lon: pos.coords.longitude, place: "" });
      },
      () => {
        clearTimeout(guard);
        done(null);
      },
      { enableHighAccuracy: false, timeout: 4000, maximumAge: 600000 },
    );
  });
}

export interface IpGeoResult {
  lat: number;
  lon: number;
  place: string;
  ip: string;
}

/**
 * Approximate location + public IP from ipwho.is, falling back to ipapi.co so one
 * provider being rate-limited doesn't blank out every caller. Shared by LocationService
 * (below) and the Weather/Network HUD panels (platform/ambient.ts).
 */
export async function ipGeoLookup(): Promise<IpGeoResult | null> {
  // ipwho.is — CORS "*", no key, generous limits.
  try {
    const d = await getJson<unknown>(
      "https://ipwho.is/?fields=success,ip,latitude,longitude,city,region",
      { timeoutMs: 7000 },
    );
    const found = coreCall<IpGeoResult | null>("info.ip_geo_ipwho", d ?? null);
    if (found) return found;
  } catch {
    /* fall through */
  }
  // ipapi.co — reflects the request Origin (so it works from the preview too).
  try {
    const d = await getJson<unknown>("https://ipapi.co/json/", { timeoutMs: 7000 });
    return coreCall<IpGeoResult | null>("info.ip_geo_ipapi", d ?? null);
  } catch {
    /* give up */
  }
  return null;
}

/** Approximate location from the public IP over HTTPS (keyless, CORS-friendly). */
async function ipLocate(): Promise<Coords | null> {
  const r = await ipGeoLookup();
  return r ? { lat: r.lat, lon: r.lon, place: r.place } : null;
}

/**
 * Resolve a place name/address → coordinates via OSM Nominatim. When the user's
 * (lat, lon) is known, bias the search to their area so a brand with branches
 * everywhere (e.g. "Blue Tokai") resolves to the nearest one, not a same-named place
 * across the country. Port of `places.py:geocode` (the Nominatim path; Android has no
 * Google Places key).
 */
export async function geocode(
  query: string,
  lat?: number,
  lon?: number,
): Promise<GeoResult | null> {
  const q = coreCall<string>("info.geocode_query", query ?? "");
  if (!q) return null;
  const haveLoc = typeof lat === "number" && typeof lon === "number";

  const fetchRows = async (bounded: boolean): Promise<GeoResult[]> => {
    const params = coreCall<string>("info.geocode_params", q, lat ?? null, lon ?? null, bounded);
    let data: unknown;
    try {
      data = await getJson(`${NOMINATIM}/search?${params}`, { timeoutMs: 9000 });
    } catch {
      return [];
    }
    // Usable rows only, nearest first when the user's position is known.
    return coreCall<GeoResult[]>("info.geocode_rows", data ?? null, q, lat ?? null, lon ?? null);
  };

  // Prefer a match inside the user's area; only fall back to the best global match.
  let rows = haveLoc ? await fetchRows(true) : await fetchRows(false);
  if (!rows.length && haveLoc) rows = await fetchRows(false);
  return rows[0] ?? null;
}

/** Great-circle distance in metres. Port of `places.py:_haversine_m`. */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  return coreCall<number>("info.haversine_m", lat1, lon1, lat2, lon2);
}

/** "420 m" / "1.8 km". Port of `places.py:_pretty_dist`. */
export function prettyDist(m: number): string {
  return coreCall<string>("info.pretty_dist", m);
}
