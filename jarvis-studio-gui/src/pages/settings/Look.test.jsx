/* Look on the phone: a saved look is shared as a file, deleted only when asked twice, and what is
   shown as chosen is what is on. */
import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { THEMES } from "../../brain/mobile/screenConfig";
import { button, words } from "../readForTests";

const artifactAction = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("../../components/Sheet", () => import("../sheetForTests"));
vi.mock("../../brain/platform", () => ({ artifactAction }));
vi.mock("../../hud/homeOrb/HomeOrb", () => ({ default: () => null }));
vi.mock("../../hud/Reactor", () => ({ default: () => null }));
vi.mock("./BlipPage", () => ({ default: () => null }));

vi.stubGlobal("window", new EventTarget());
const { default: LookPage } = await import("./Look");
const { backgroundOf, cardsOn, colourName, lookLine } = await import("./lookNames");

const values = new Map();
beforeEach(() => {
  values.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, String(v)),
    removeItem: (k) => values.delete(k),
  });
});
async function show(screen) {
  const onPatch = vi.fn();
  let view;
  await act(
    async () => (view = create(<LookPage screen={screen} onClose={vi.fn()} onPatch={onPatch} />)),
  );
  return { view, onPatch };
}
const press = (view, name) => act(async () => button(view, name).props.onClick());

it("shares a saved look as a file, and deletes it only when asked twice", async () => {
  const theme = { name: "Night Ops", accent: "#ff3355" };
  const { view, onPatch } = await show({ presets: [theme] });
  await press(view, "Saved looks");
  const picker = view.root.findAll(
    (n) => n.type === "input" && n.props.type === "file" && /json/.test(n.props.accept || ""),
  )[0];
  expect(picker.props.accept).toContain("text/plain"); // what it was shared as
  await press(view, "Night Ops");
  await press(view, "Share it as a file");
  expect(artifactAction).toHaveBeenCalledWith(
    "share",
    "Night Ops.jarvis-theme.json",
    JSON.stringify({ jarvis_theme: 1, ...theme }, null, 2),
  );
  await press(view, "Delete it");
  expect(onPatch).not.toHaveBeenCalled();
  await press(view, "Delete it");
  expect(onPatch).toHaveBeenCalledWith({ delete_preset: "Night Ops" });
  await act(async () => view.unmount());
});

it("resets only after a yes", async () => {
  const { view, onPatch } = await show({});
  await press(view, "Reset to defaults");
  expect(onPatch).not.toHaveBeenCalled();
  expect(words(view)).toContain("Your saved looks stay.");
  await press(view, "Reset");
  expect(onPatch).toHaveBeenCalledWith({ reset: true });
  await act(async () => view.unmount());
});

it("names the colour, the background and the cards that are on", () => {
  expect(colourName(THEMES.gold[0])).toBe("Gold");
  expect(colourName("#123456")).toBe("Your own");
  // Behind the orb the plain backgrounds all look the same, so they have one name.
  expect(backgroundOf({ core: "orb", background: "solid" })[1]).toBe("Midnight");
  expect(backgroundOf({ core: "reactor", background: "solid" })[1]).toBe("Glow");
  expect(lookLine({ accent: THEMES.gold[0], background: "grid" })).toBe("Gold, grid");
  expect(cardsOn({ system: true, power: false }).map(([id]) => id)).toContain("system");
  expect(cardsOn({ system: true, power: false }).map(([id]) => id)).not.toContain("power");
});
