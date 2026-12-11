import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  applyScreenAction,
  cleanLook,
  PANEL_IDS,
  type ScreenArgs,
  matchTheme,
  moveInColumn,
  patchScreenConfig,
  loadScreenConfig,
  panelShown,
  SCREEN_PRESETS,
  THEMES,
} from "./screenConfig";
import { cleanTopBar, DEFAULT_TOP_BAR, TOP_BAR_ACTIONS } from "./topBarConfig";
import { toolPalette } from "../tools/registry";

/** Minimal Storage stub — this suite runs in node, which has no localStorage.
 *  Same shape as the one in memory/proceduralMigration.test.ts. */
class TestStorage {
  private values = new Map<string, string>();
  getItem(k: string): string | null {
    return this.values.has(k) ? this.values.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.values.set(k, String(v));
  }
  removeItem(k: string): void {
    this.values.delete(k);
  }
  clear(): void {
    this.values.clear();
  }
}

/**
 * Regression: the ten `action` values the tool schema advertises for
 * customize_screen shared NO value with the seven applyScreenAction branched on, so
 * every call the model made fell straight to "I didn't understand that screen
 * customisation" — the whole tool was dead. The existing dispatch test missed it by
 * calling with the INTERNAL name ("accent") rather than an advertised one.
 *
 * This walks the palette itself, so re-adding an action to the schema without an
 * implementation fails here instead of silently on the device.
 */
function advertised(): Record<string, string[]> {
  const tool = toolPalette({ tier: "groq", keys: { groq: ["x"] } } as never).find(
    (t) => t.name === "customize_screen",
  );
  const props = (tool?.parameters?.properties ?? {}) as Record<string, { enum?: string[] }>;
  return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v.enum ?? []]));
}

/** Values each action needs to be well-formed; irrelevant ones are ignored. */
const ARGS: Record<string, ScreenArgs> = {
  set_theme: { colour: "red" },
  set_style: { style: "ironman" },
  set_background: { background: "grid" },
  set_density: { density: "compact" },
  show_panel: { panel: "weather" },
  hide_panel: { panel: "weather" },
  toggle_panel: { panel: "weather" },
  move_panel: { panel: "weather", direction: "left" },
};
const act = (action: string, args: ScreenArgs = {}) => applyScreenAction({ do: action, ...args });

describe("customize_screen", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: new TestStorage(),
    });
  });
  afterEach(() => Reflect.deleteProperty(globalThis, "localStorage"));

  it("advertises at least one action", () => {
    expect(advertised().action?.length).toBeGreaterThan(0);
  });

  it("accepts every action name it advertises to the model", () => {
    const rejected = advertised().action!.filter((name) => !act(name, ARGS[name]).ok);
    expect(rejected).toEqual([]);
  });

  it("accepts every choice it advertises, for the action that takes it", () => {
    const choices = advertised();
    const uses: [string, string, ScreenArgs][] = [
      ["colour", "set_theme", {}],
      ["style", "set_style", {}],
      ["background", "set_background", {}],
      ["density", "set_density", {}],
      ["panel", "toggle_panel", {}],
      ["direction", "move_panel", { panel: "agenda" }],
    ];
    for (const [key, action, extra] of uses) {
      expect(choices[key]!.length, key).toBeGreaterThan(0);
      for (const value of choices[key]!)
        expect(act(action, { ...extra, [key]: value }).ok, `${key}=${value}`).toBe(true);
    }
    expect(choices.panel).toEqual(PANEL_IDS);
  });

  it("reads the layout with no action, and drops the old internal names", () => {
    expect(applyScreenAction({}).ok).toBe(true);
    expect(act("accent", { colour: "red" }).ok).toBe(false);
  });

  it("set_theme persists a named colour as the theme's two hex colours", () => {
    const cfg = act("set_theme", { colour: "red" }).config;
    expect([cfg?.accent, cfg?.accent2, cfg?.rgb]).toEqual(["#ff4d57", "#ff9197", [255, 77, 87]]);
    expect(act("set_theme", { hex: "#123456" }).config?.accent).toBe("#123456");
    // A phrase is no colour: the model picks a name or gives a code.
    expect(act("set_theme", { colour: "dark red please" }).ok).toBe(false);
    expect(act("set_theme", { colour: "plaid" }).ok).toBe(false);
  });

  it("set_style switches the whole look and leaves the colours alone", () => {
    act("set_theme", { colour: "amber" });
    const cfg = act("set_style", { style: "ironman" }).config;
    expect(cfg).toMatchObject({
      cards: "hud",
      core: "reactor",
      gauges: "rings",
      accent: "#ffb648",
    });
    expect(act("set_style", { style: "modern" }).config?.core).toBe("orb");
    expect(act("set_style", { style: "Iron Man mode" }).ok).toBe(false);
    expect(act("set_style", { preset: "sparkly" }).ok).toBe(false);
  });

  it("a picture can't be set by voice", () => {
    expect(act("set_background", { background: "3d" }).config?.background).toBe("3d");
    expect(act("set_background", { background: "image" }).ok).toBe(false);
  });

  it("toggle_panel flips a visible panel off, then back on", () => {
    expect(act("toggle_panel", { panel: "weather" }).config?.panels?.weather).toBe(false);
    expect(act("toggle_panel", { panel: "weather" }).config?.panels?.weather).toBe(true);
    expect(act("toggle_panel", { panel: "the weather card" }).ok).toBe(false);
  });

  it("hide_all hides every panel and show_all brings them back", () => {
    const hidden = act("hide_all").config?.panels ?? {};
    expect(Object.keys(hidden).length).toBeGreaterThan(0);
    expect(Object.values(hidden).every((v) => v === false)).toBe(true);
    const shown = act("show_all").config?.panels ?? {};
    expect(Object.values(shown).every((v) => v === true)).toBe(true);
  });

  it("reset clears the stored layout but keeps saved themes", () => {
    patchScreenConfig({ accent: "#ff4d57", save_preset: "Mine" });
    act("set_theme", { colour: "green" });
    expect(act("reset").config).toEqual({
      presets: [expect.objectContaining({ name: "Mine", accent: "#ff4d57" })],
    });
    patchScreenConfig({ delete_preset: "mine" });
  });

  it("reset clears the stored layout", () => {
    act("set_theme", { colour: "red" });
    expect(act("reset").ok).toBe(true);
    expect(act("get").config).toBeUndefined();
  });

  it("move_panel up/down reorders instead of throwing", () => {
    const down = act("move_panel", { panel: "system", direction: "down" }).config?.order;
    expect(down?.left).toEqual(["power", "system", "agenda"]);
    const up = act("move_panel", { panel: "system", direction: "up" }).config?.order;
    expect(up?.left).toEqual(["system", "power", "agenda"]);
    expect(act("move_panel", { panel: "weather", direction: "sideways" }).ok).toBe(false);
  });

  it("still rejects an action it genuinely does not know", () => {
    expect(act("make_it_sparkle").ok).toBe(false);
  });
});

describe("the look (desktop clean_look / set_screen)", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: new TestStorage(),
    });
  });
  afterEach(() => Reflect.deleteProperty(globalThis, "localStorage"));

  it("keeps only valid values: they all end up in CSS", () => {
    expect(
      cleanLook({
        accent: "FF4D57",
        accent2: "red; background:url(x)",
        font: "comic",
        cards: "hud",
        corners: 99,
        glow: "-5",
        background: "image",
        image: "javascript:alert(1)",
      }),
    ).toEqual({
      accent: "#ff4d57",
      rgb: [255, 77, 87],
      cards: "hud",
      corners: 24,
      glow: 0,
      background: "image",
    });
  });

  it("one colour picked derives a lighter second one", () => {
    expect(patchScreenConfig({ accent: "#000000" }).accent2).toBe("#6b6b6b");
  });

  it("saves the current look as a theme, applies it by name, and deletes it", () => {
    patchScreenConfig({ style: "ironman", accent: "#22e39a", save_preset: "  Sonar  " });
    patchScreenConfig({ style: "modern", accent: "#3b82f6" });
    const back = patchScreenConfig({ preset: "sonar" });
    expect(back).toMatchObject({ core: "reactor", accent: "#22e39a" });
    expect(back.presets?.map((p) => p.name)).toEqual(["Sonar"]);
    expect(patchScreenConfig({ delete_preset: "SONAR" }).presets).toEqual([]);
  });

  it("a theme saved before any change records the default look, colours included", () => {
    expect(patchScreenConfig({ save_preset: "Plain" }).presets?.[0]).toMatchObject({
      name: "Plain",
      accent: "#00e5ff",
      background: "3d",
      core: "orb",
    });
  });

  it("imports a theme file: saved under its name, then applied, junk dropped", () => {
    const cfg = patchScreenConfig({
      import_preset: { name: "Sub", accent: "#ff8a3d", core: "reactor", evil: "<script>" },
    });
    expect(cfg).toMatchObject({ accent: "#ff8a3d", core: "reactor" });
    expect(cfg.presets).toEqual([
      { name: "Sub", accent: "#ff8a3d", rgb: [255, 138, 61], core: "reactor" },
    ]);
  });

  it("toggles a panel from its current state", () => {
    expect(patchScreenConfig({ panels: { weather: "toggle" } }).panels?.weather).toBe(false);
    expect(patchScreenConfig({ panels: { weather: "toggle" } }).panels?.weather).toBe(true);
  });
  it("starts the monitor-style cards off, and toggles them on", () => {
    expect(panelShown({}, "network")).toBe(false);
    expect(panelShown({}, "weather")).toBe(true);
    expect(patchScreenConfig({ panels: { network: "toggle" } }).panels?.network).toBe(true);
    expect(panelShown({ network: true }, "network")).toBe(true);
  });
});

describe("moveInColumn (the phone's one-column order)", () => {
  const base = { left: ["system", "power", "agenda"], right: ["weather", "network", "terminal"] };

  it("moves within a rail", () => {
    expect(moveInColumn(base, "power", -1)).toEqual({
      left: ["power", "system", "agenda"],
      right: base.right,
    });
  });

  it("crosses the rail boundary by trading with the neighbour, keeping rail sizes", () => {
    expect(moveInColumn(base, "agenda", 1)).toEqual({
      left: ["system", "power", "weather"],
      right: ["agenda", "network", "terminal"],
    });
  });

  it("is a no-op past either end or for an unknown panel", () => {
    expect(moveInColumn(base, "system", -1)).toEqual(base);
    expect(moveInColumn(base, "terminal", 1)).toEqual(base);
    expect(moveInColumn(base, "nope", 1)).toEqual(base);
  });

  it("falls back to the default layout when nothing is stored", () => {
    expect(moveInColumn(undefined, "system", 1).left).toEqual(["power", "system", "agenda"]);
  });
});

describe("saved Android top bar", () => {
  beforeEach(() => Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new TestStorage() }));
  afterEach(() => { Reflect.deleteProperty(globalThis, "localStorage"); });
  it("preserves choices and ordering across reloads and unrelated appearance changes", () => {
    const topBar = { showStatus: false, showLabels: true, buttons: ["tasks", "menu", "devices"] as const };
    patchScreenConfig({ topBar: { ...topBar, buttons: [...topBar.buttons] } });
    expect(loadScreenConfig()?.topBar).toEqual(topBar);
    patchScreenConfig({ accent: "amber", style: "ironman" });
    expect(loadScreenConfig()?.topBar).toEqual(topBar);
    patchScreenConfig({ reset: true });
    expect(cleanTopBar(loadScreenConfig()?.topBar)).toEqual(DEFAULT_TOP_BAR);
  });
  it("validates persisted buttons without truncating choices and retains an editor route", () => {
    expect(cleanTopBar(undefined)).toEqual(DEFAULT_TOP_BAR);
    const clean = cleanTopBar({ showStatus: "no", showLabels: true, buttons: ["tasks", "tasks", "__proto__", "devices", "phone", "sound"] });
    expect(clean).toEqual({ showStatus: true, showLabels: true, buttons: ["tasks", "devices", "phone", "sound", "settings"] });
    expect(cleanTopBar({ buttons: [] }).buttons).toEqual(["settings"]);
    expect(cleanTopBar({ buttons: ["menu"] }).buttons).toEqual(["menu"]);
    const first = cleanTopBar(); first.buttons.pop();
    expect(cleanTopBar()).toEqual(DEFAULT_TOP_BAR);
  });
  it("persists every available shortcut in the chosen order across unrelated updates", () => {
    const buttons = Object.keys(TOP_BAR_ACTIONS).reverse() as (keyof typeof TOP_BAR_ACTIONS)[];
    patchScreenConfig({ topBar: { showStatus: false, showLabels: true, buttons } });
    patchScreenConfig({ accent: "amber" });
    expect(loadScreenConfig()?.topBar?.buttons).toEqual(buttons);
  });
});

describe("the tables Customize renders from", () => {
  beforeEach(() => Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new TestStorage() }));

  // THEMES and SCREEN_PRESETS are drawn in Customize; the core (hud.rs) applies its own
  // copy. They must agree, or a swatch would set a colour other than the one it shows.
  it("every swatch sets the colours it shows", () => {
    for (const [name, pair] of Object.entries(THEMES)) expect(matchTheme(name)).toEqual(pair);
  });

  it("every built-in style sets the look Customize previews", () => {
    for (const [style, look] of Object.entries(SCREEN_PRESETS)) {
      localStorage.clear();
      expect(patchScreenConfig({ style })).toEqual(look);
    }
  });

  it("the monitor cards start off in the core too", () => {
    for (const card of ["system", "power", "network", "terminal", "weather"]) {
      localStorage.clear();
      const shownAfterToggle = patchScreenConfig({ panels: { [card]: "toggle" } }).panels?.[card];
      expect(shownAfterToggle).toBe(!panelShown(undefined, card));
    }
  });
});

