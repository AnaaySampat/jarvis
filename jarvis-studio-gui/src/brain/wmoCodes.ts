/**
 * WMO weather-code → [text, glyph], and the wind unit. Shared by tools/http.ts (spoken
 * text only) and platform/ambient.ts (text + HUD glyph). Port of weather.py's `_WMO` table.
 */
export const WMO: Record<number, [string, string]> = {
  0: ["clear", "☀"],
  1: ["mainly clear", "🌤"],
  2: ["partly cloudy", "⛅"],
  3: ["overcast", "☁"],
  45: ["fog", "🌫"],
  48: ["rime fog", "🌫"],
  51: ["light drizzle", "🌦"],
  53: ["drizzle", "🌦"],
  55: ["dense drizzle", "🌧"],
  61: ["light rain", "🌦"],
  63: ["rain", "🌧"],
  65: ["heavy rain", "🌧"],
  66: ["freezing rain", "🌧"],
  67: ["freezing rain", "🌧"],
  71: ["light snow", "🌨"],
  73: ["snow", "🌨"],
  75: ["heavy snow", "❄"],
  77: ["snow grains", "🌨"],
  80: ["showers", "🌦"],
  81: ["showers", "🌧"],
  82: ["violent showers", "⛈"],
  85: ["snow showers", "🌨"],
  86: ["snow showers", "🌨"],
  95: ["thunderstorm", "⛈"],
  96: ["thunderstorm", "⛈"],
  99: ["thunderstorm", "⛈"],
};

/** The codes whose text describes the sky ("overcast") rather than something falling. */
export const SKY_CODES = new Set([0, 1, 2, 3]);
/** The thunderstorm codes. */
export const STORM_CODES = new Set([95, 96, 99]);

/** [text, glyph] for a WMO weather code, or a placeholder pair if unknown. */
export function wmo(code: unknown): [string, string] {
  const n = Number(code);
  return Number.isFinite(n) && WMO[n] ? WMO[n] : ["—", "•"];
}

/** Regions whose road signs are in mph (plus US territories and the Crown dependencies).
 *  Everywhere else reads wind in km/h. */
const MPH_REGIONS = new Set("US GB LR MM PR GU VI AS MP IM JE GG".split(" "));

/** Regions that read temperatures in Fahrenheit. */
const FAHRENHEIT_REGIONS = new Set("US PR GU VI AS MP LR BS BZ KY PW FM MH".split(" "));

/** Open-Meteo's `temperature_unit` and the label to print, from the phone's locale. */
export function tempUnit(locale: string = globalThis.navigator?.language ?? ""): {
  param: "fahrenheit" | "celsius";
  label: "°F" | "°C";
} {
  let region: string | undefined;
  try {
    region = new Intl.Locale(locale).region;
  } catch {
    // empty or malformed locale → the default
  }
  return region && FAHRENHEIT_REGIONS.has(region)
    ? { param: "fahrenheit", label: "°F" }
    : { param: "celsius", label: "°C" };
}

/** Open-Meteo's `wind_speed_unit` and the label to print, from the phone's locale. A
 *  locale without a region ("en") gets km/h: most of the world, and the phone's own
 *  locale (en-IN) always carries one. */
export function windUnit(locale: string = globalThis.navigator?.language ?? ""): {
  param: "mph" | "kmh";
  label: "mph" | "km/h";
} {
  let region: string | undefined;
  try {
    region = new Intl.Locale(locale).region;
  } catch {
    // empty or malformed locale → the default
  }
  return region && MPH_REGIONS.has(region)
    ? { param: "mph", label: "mph" }
    : { param: "kmh", label: "km/h" };
}
