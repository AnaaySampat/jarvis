import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Customize from "./Customize";

vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
// The real Sheet portals to <body>; this keeps the header's back button testable.
vi.mock("./Sheet", () => ({
  default: ({ title, onBack, backLabel, children, footer }) => (
    <section>
      {onBack ? (
        <button type="button" aria-label="Back" onClick={onBack}>
          {backLabel}
        </button>
      ) : (
        <h2>{title}</h2>
      )}
      {children}
      {footer}
    </section>
  ),
}));

const values = new Map();
beforeEach(() => {
  values.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, String(v)),
    removeItem: (k) => values.delete(k),
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

const text = (node) => (typeof node === "string" ? node : (node.children ?? []).map(text).join(""));
const row = (root, title) =>
  root
    .findAllByType("button")
    .find(
      (b) =>
        b.props.className?.includes("cz-menu-row") &&
        text(b.findByProps({ className: "sp-nav-title" })) === title,
    );

async function render() {
  let view;
  await act(async () => {
    view = create(<Customize screen={{}} onClose={vi.fn()} onPatch={vi.fn()} />);
  });
  return view;
}

it("opens on a short menu, one row per page, with Blip in its own group", async () => {
  const view = await render();
  const titles = view.root.findAll((n) => n.props.className === "sp-nav-title").map((n) => text(n));
  expect(titles).toEqual([
    "Theme",
    "Colours & style",
    "Background",
    "Home cards",
    "Shortcut bar",
    "Blip",
  ]);
  const groups = view.root.findAll((n) => n.props.className === "sp-nav-label").map(text);
  expect(groups).toEqual(["Look", "Layout", "Companion"]);
  // Nothing from the pages shows on the menu.
  expect(view.root.findAll((n) => n.props.className === "cz-swatches")).toHaveLength(0);
});

it("Blip's page switches it off and back, and Back returns to the menu", async () => {
  const view = await render();
  await act(async () => row(view.root, "Blip").props.onClick());
  expect(text(view.root.findByProps({ className: "cz-blip-name" }))).toBe("Blip");
  expect(view.root.findAll((n) => n.props.className === "cz-mood")).toHaveLength(8);

  const toggle = view.root.find((n) => n.props.label === "Show Blip" && n.props.onChange);
  await act(async () => toggle.props.onChange(false));
  expect(JSON.parse(values.get("jarvis.pet.v1")).enabled).toBe(false);

  await act(async () => view.root.findByProps({ "aria-label": "Back" }).props.onClick());
  expect(text(row(view.root, "Blip"))).toContain("Hidden");
});
