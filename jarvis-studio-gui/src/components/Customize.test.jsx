import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Customize from "./Customize";

const artifactAction = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("../brain/platform", () => ({ artifactAction }));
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

it("opens on a short menu, one row per page", async () => {
  const view = await render();
  const titles = view.root.findAll((n) => n.props.className === "sp-nav-title").map((n) => text(n));
  expect(titles).toEqual(["Theme", "Colours & style", "Background", "Home cards"]);
  const groups = view.root.findAll((n) => n.props.className === "sp-nav-label").map(text);
  expect(groups).toEqual(["Look", "Layout"]);
  // Nothing from the pages shows on the menu.
  expect(view.root.findAll((n) => n.props.className === "cz-swatches")).toHaveLength(0);
});

it("saves a theme as a file, and its picker accepts that file back", async () => {
  const theme = { name: "Night Ops", accent: "#ff3355" };
  let view;
  await act(async () => {
    view = create(<Customize screen={{ presets: [theme] }} onClose={vi.fn()} onPatch={vi.fn()} />);
  });
  await act(async () => row(view.root, "Theme").props.onClick());
  const share = view.root.findByProps({ "aria-label": "Save Night Ops to a file" });
  await act(async () => share.props.onClick());
  expect(artifactAction).toHaveBeenCalledWith(
    "share",
    "Night Ops.jarvis-theme.json",
    JSON.stringify({ jarvis_theme: 1, ...theme }, null, 2),
  );
  const picker = view.root.findAll(
    (n) => n.type === "input" && n.props.type === "file" && /json/.test(n.props.accept || ""),
  )[0];
  expect(picker.props.accept).toContain("text/plain");
});
