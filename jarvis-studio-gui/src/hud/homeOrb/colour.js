/* colour.js — the orb's two colours: the user's accent, and the one beside it on the wheel
   (cyan gets blue, amber gets orange). The second is also the light the orb throws. */

const FALLBACK = [0, 229 / 255, 1];

/** "#00e5ff" or "#0ef" as [r, g, b] in 0..1; anything else gives JARVIS's cyan. */
export function parseHex(hex) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return FALLBACK;
  const full = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
}

/** [accent, second], each [r, g, b] in 0..1. */
export function orbColours(hex) {
  const [r, g, b] = parseHex(hex);
  const hi = Math.max(r, g, b),
    d = hi - Math.min(r, g, b);
  if (d < 0.12)
    return [
      [r, g, b],
      [0.52, 0.66, 1],
    ]; // white and greys have no neighbour: blue
  let h = (hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  h = (h + (h > 20 && h < 95 ? -24 : 36) + 360) % 360; // yellows go to orange, never to green
  const part = (n) => {
    const k = (n + h / 60) % 6;
    return 1 - 0.72 * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [
    [r, g, b],
    [part(5), part(3), part(1)],
  ];
}

export const cssRgb = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(" ")})`;

const light = (c) => {
  const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The accent for words and controls: the user's own colour, made lighter only as far as it
 *  takes to be read on the home's near-black (and to carry dark signs on it). */
export function readable(hex) {
  const c = parseHex(hex);
  let mix = 0;
  const at = () => c.map((v) => v + (1 - v) * mix);
  while (mix < 1 && light(at()) < 0.2) mix += 0.05;
  return cssRgb(at());
}
