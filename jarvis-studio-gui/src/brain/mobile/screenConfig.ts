/**
 * HUD look & layout persisted on-device (replaces desktop `customize_screen` / sendScreen).
 * Mirrors the desktop's groq_bridge.set_screen / clean_look: the look is a set of
 * validated settings (they all end up in CSS), with built-in and saved presets.
 *
 * The decisions — which look values are valid, what a patch or a `customize_screen`
 * call changes — are the Rust core's `hud` domain (core/src/hud.rs). This module keeps
 * the storage, the top bar (topBarConfig.ts) and the constants the UI renders from.
 */

import { coreCall } from "../core";
import { cleanTopBar, type TopBarConfig } from "./topBarConfig";

export type Rgb = [number, number, number];

export interface ScreenLook {
  accent?: string;
  accent2?: string;
  rgb?: Rgb;
  background?: string;
  image?: string;
  font?: string;
  cards?: string;
  core?: string;
  gauges?: string;
  corners?: number;
  glow?: number;
}

export interface ScreenPreset extends ScreenLook {
  name: string;
}

export interface ScreenConfig extends ScreenLook {
  topBar?: TopBarConfig;
  density?: string;
  panels?: Record<string, boolean>;
  order?: { left?: string[]; right?: string[] };
  presets?: ScreenPreset[];
}

/** A patch from Customize or the screen tool: look/layout keys plus preset verbs. */
export interface ScreenPatch extends Omit<ScreenConfig, "panels"> {
  panels?: Record<string, boolean | "toggle">;
  style?: string;
  preset?: string;
  save_preset?: string;
  delete_preset?: string;
  import_preset?: Record<string, unknown>;
  reset?: boolean;
}

const KEY = "jarvis.android.screen.v1";

// Cards the home screen leaves off until they're switched on (Customize, or "show the
// network card"): device, battery, network and the action log read like a system
// monitor, and a new user should see an assistant. (hud.rs PANELS_OFF decides the
// same for "toggle"; this copy is for rendering, which asks once per card.)
const PANELS_OFF = new Set(["system", "power", "network", "terminal"]);

/** The home cards, by id (hud.rs DEFAULT_LEFT then DEFAULT_RIGHT). */
export const PANEL_IDS = ["system", "power", "agenda", "weather", "network", "terminal"];
/** The backgrounds a request can pick: Customize's, less a picture (chosen there only). */
export const BACKGROUND_IDS = ["grid", "solid", "aurora", "minimal", "3d"];
export const DENSITY_IDS = ["normal", "compact"];

/** Whether a home card shows: as set, else on unless it's one of PANELS_OFF. */
export const panelShown = (panels: Record<string, boolean> | undefined, key: string): boolean =>
  panels?.[key] ?? !PANELS_OFF.has(key);

// The home screen's look, as presets. A built-in one leaves the colours and the
// background alone; a saved one carries every look key. None of them touch the layout
// (panels, order, density). Customize renders from these; hud.rs applies them (the
// tests check the two agree).
export const SCREEN_PRESETS: Record<string, ScreenLook> = {
  modern: { font: "clean", corners: 14, glow: 40, cards: "clean", core: "orb", gauges: "bars" },
  ironman: { font: "hud", corners: 3, glow: 100, cards: "hud", core: "reactor", gauges: "rings" },
};
// The look before anything is changed (the store keeps only what was changed).
export const DEFAULT_LOOK: ScreenLook & { density: string } = {
  accent: "#00e5ff",
  accent2: "#6fe9ff",
  rgb: [0, 229, 255],
  background: "3d",
  density: "normal",
  ...SCREEN_PRESETS.modern,
};

// Named accent themes → [accent, accent2] (the desktop's actions._THEMES), for
// Customize's swatches; matchTheme (hud.rs) reads the same table.
export const THEMES: Record<string, [string, string]> = {
  cyan: ["#00e5ff", "#6fe9ff"],
  blue: ["#3b82f6", "#93c5fd"],
  amber: ["#ffb648", "#ffd591"],
  gold: ["#ffd24a", "#ffe89a"],
  red: ["#ff4d57", "#ff9197"],
  crimson: ["#ff2d55", "#ff8095"],
  green: ["#22e39a", "#8bf0cb"],
  lime: ["#9ee64d", "#caf29a"],
  purple: ["#a872ff", "#cdaaff"],
  magenta: ["#ff5cf0", "#ffa9f6"],
  pink: ["#ff77c8", "#ffb3e0"],
  orange: ["#ff8a3d", "#ffbb85"],
  white: ["#e8f4ff", "#ffffff"],
};

// JSON carries neither `undefined` nor NaN/Infinity. A non-finite number goes as its
// String() (every check the core makes treats "NaN" as NaN would be treated), and a
// panel switch is reduced to what it means here: "toggle" or on/off.
const wire = <T>(v: T): T =>
  v === undefined
    ? v
    : (JSON.parse(
        JSON.stringify(v, (_k, x: unknown) =>
          typeof x === "number" && !Number.isFinite(x) ? String(x) : x,
        ),
      ) as T);

function wirePatch(patch: ScreenPatch): ScreenPatch {
  const panels =
    patch.panels &&
    Object.fromEntries(
      Object.entries(patch.panels).map(([k, v]) => [k, v === "toggle" ? v : Boolean(v)]),
    );
  return wire({ ...patch, panels, topBar: undefined });
}

/** A colour → hex: a theme name exactly, or a hex code. */
export function matchTheme(value: unknown): [string, string] | null {
  return coreCall<[string, string] | null>("hud.match_theme", wire(value) ?? null);
}

/**
 * The valid look settings in `d` (a patch, a saved preset or an imported theme),
 * normalised; everything else is dropped. They all reach the HUD's CSS, so they're
 * checked strictly here, where every caller passes through.
 */
export function cleanLook(d: unknown): ScreenLook {
  if (!d || typeof d !== "object") return {};
  return coreCall<ScreenLook>("hud.clean_look", wire(d));
}

export function loadScreenConfig(): ScreenConfig | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ScreenConfig) : null;
  } catch {
    return null;
  }
}

function saveScreenConfig(cfg: ScreenConfig): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(cfg));
  } catch {
    /* quota */
  }
}

/**
 * Apply a (partial) patch and persist it: `reset` (the saved presets stay), the look
 * keys (cleanLook), presets (`style` built-in, `preset` by name, `save_preset` the
 * current look, `delete_preset`, `import_preset` a theme: saved, then applied),
 * density, `panels` (true / false / "toggle") and a whole `order`.
 */
export function patchScreenConfig(patch: ScreenPatch): ScreenConfig {
  const prev = loadScreenConfig() ?? {};
  if (patch.reset) {
    const kept: ScreenConfig = prev.presets?.length ? { presets: prev.presets } : {};
    try {
      if (kept.presets) saveScreenConfig(kept);
      else localStorage.removeItem(KEY);
    } catch {
      /* storage unavailable — nothing persisted to clear */
    }
    return kept;
  }
  const next = coreCall<ScreenConfig>("hud.apply_patch", prev, wirePatch(patch));
  if (patch.topBar !== undefined) next.topBar = cleanTopBar(patch.topBar);
  saveScreenConfig(next);
  return next;
}

/**
 * Move a panel one place up (-1) or down (+1) in the phone's single column: the
 * left rail, then the right. Each rail keeps its length so the desktop layout stays
 * balanced, which means a panel crossing the boundary trades rails with its
 * neighbour. Past either end it's a no-op.
 */
export function moveInColumn(
  order: ScreenConfig["order"],
  panel: string,
  delta: number,
): { left: string[]; right: string[] } {
  return coreCall("hud.move_in_column", wire(order) ?? null, panel, delta);
}

/** What the core decided a customize_screen call does (hud.rs ScreenStep). */
type ScreenStep =
  | { kind: "get" | "reset" | "fail"; summary: string }
  | { kind: "patch"; patch: ScreenPatch; summary: string };

/** A customize_screen call (hud.rs ScreenArgs): each setting one of its choices. */
export interface ScreenArgs {
  /** The action; none reads the current layout. */
  do?: string;
  /** A THEMES name. */
  colour?: string;
  /** #RRGGBB. */
  hex?: string;
  /** A SCREEN_PRESETS id. */
  style?: string;
  /** A saved theme's name. */
  preset?: string;
  background?: string;
  density?: string;
  /** A PANEL_IDS id. */
  panel?: string;
  direction?: "up" | "down" | "left" | "right" | string;
}

/** Apply a customize_screen tool action. */
export function applyScreenAction(args: ScreenArgs): {
  ok: boolean;
  summary: string;
  config?: ScreenConfig;
} {
  const step = coreCall<ScreenStep>("hud.screen_action", wire(args), loadScreenConfig());
  const { summary } = step;
  switch (step.kind) {
    case "get":
      return { ok: true, summary, config: loadScreenConfig() ?? undefined };
    case "reset": {
      const config = patchScreenConfig({ reset: true });
      return { ok: true, summary, config: Object.keys(config).length ? config : undefined };
    }
    case "patch":
      return { ok: true, summary, config: patchScreenConfig(step.patch) };
    default:
      return { ok: false, summary };
  }
}
