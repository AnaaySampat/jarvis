/**
 * WMO weather-code → [text, glyph], and the wind unit. Shared by tools/http.ts (spoken
 * text only) and platform/ambient.ts (text + HUD glyph). Port of weather.py's `_WMO` table.
 *
 * The table and the unit decisions are Rust: `core/src/content/weather.rs`. The locale
 * parsing (`Intl.Locale`) is the platform's, so it stays here.
 */

import { coreCall } from "./core";

/** [text, glyph] for a WMO weather code, or a placeholder pair if unknown. */
export function wmo(code: unknown): [string, string] {
  const n = Number(code);
  return coreCall("content.wmo", Number.isFinite(n) ? n : null);
}

/** The region of a locale ("en-US" → "US"); undefined when empty or malformed. */
function regionOf(locale: string): string | undefined {
  try {
    return new Intl.Locale(locale).region;
  } catch {
    return undefined; // empty or malformed locale → the default
  }
}

/** Open-Meteo's `temperature_unit` and the label to print, from the phone's locale. */
export function tempUnit(locale: string = globalThis.navigator?.language ?? ""): {
  param: "fahrenheit" | "celsius";
  label: "°F" | "°C";
} {
  return coreCall("content.temp_unit", regionOf(locale) ?? null);
}

/** Open-Meteo's `wind_speed_unit` and the label to print, from the phone's locale. A
 *  locale without a region ("en") gets km/h: most of the world, and the phone's own
 *  locale (en-IN) always carries one. */
export function windUnit(locale: string = globalThis.navigator?.language ?? ""): {
  param: "mph" | "kmh";
  label: "mph" | "km/h";
} {
  return coreCall("content.wind_unit", regionOf(locale) ?? null);
}
