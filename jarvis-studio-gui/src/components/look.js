/* look.js — changing the look, for both of its editors: the desktop's Customize.jsx and the
   phone's pages/settings/Look.jsx. They send partial patches; screenConfig.ts checks and
   stores them. */
import { useRef, useState } from "react";
import { artifactAction } from "../brain/platform";
import { DEFAULT_LOOK } from "../brain/mobile/screenConfig";
import { IS_MOBILE } from "../utils/phone";

// The built-in presets (screenConfig.SCREEN_PRESETS): they keep your colours.
export const BUILT_IN = [
  {
    id: "modern",
    label: "Modern",
    look: { font: "clean", corners: 14, glow: 40, cards: "clean", core: "orb", gauges: "bars" },
  },
  {
    id: "ironman",
    label: "Iron Man",
    look: { font: "hud", corners: 3, glow: 100, cards: "hud", core: "reactor", gauges: "rings" },
  },
];
const LOOK_KEYS = [
  "accent",
  "accent2",
  "background",
  "image",
  "font",
  "corners",
  "glow",
  "cards",
  "core",
  "gauges",
];

/** Whether the look `s` is this preset now. */
export const isLook = (s, look) =>
  Object.keys(look).every((k) => k === "name" || k === "rgb" || s[k] === look[k]);

/* Sliders and colour pickers fire on every move: show the value at once and store
   it at most every 120 ms (the stored config can hold a background picture, too big
   to rewrite on every pixel of a drag). */
export function useLivePatch(screen, onPatch) {
  const [draft, setDraft] = useState({});
  const pending = useRef(null);
  const set = (patch) => {
    setDraft((d) => ({ ...d, ...patch }));
    if (pending.current) {
      Object.assign(pending.current, patch);
      return;
    }
    pending.current = { ...patch };
    setTimeout(() => {
      const p = pending.current;
      pending.current = null;
      onPatch(p); // stored synchronously, so `screen` now has it
      setDraft({});
    }, 120);
  };
  return [{ ...DEFAULT_LOOK, ...(screen || {}), ...draft }, set];
}

/* A picture for the background, shrunk to a ≤1280px JPEG so it fits the phone's
   storage cap (screenConfig.ts). */
export async function shrinkImage(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.82);
}

// A saved theme as a file to share: a download on the desktop, Android's share sheet on
// the phone (its WebView has no download path).
export function saveThemeFile(preset) {
  const json = JSON.stringify({ jarvis_theme: 1, ...preset }, null, 2);
  const name = `${preset.name.replace(/[^\w -]+/g, "").trim() || "theme"}.jarvis-theme.json`;
  // The WebView has no downloads: on the phone the file goes out through Android's share
  // sheet (save it to Files, send it to yourself), as an artifact does.
  if (IS_MOBILE) return artifactAction("share", name, json);
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A look someone shared, ready for `import_preset`; throws when the file isn't one. */
export async function readThemeFile(file) {
  const t = JSON.parse(await file.text());
  if (!t || typeof t !== "object" || !LOOK_KEYS.some((k) => k in t)) throw new Error("not a theme");
  return { ...t, name: t.name || file.name.replace(/(\.jarvis-theme)?\.json$/i, "") };
}
