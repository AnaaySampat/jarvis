import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Settings from "./Settings";
import { useAndroidBack } from "../hooks/useAndroidBack";

vi.mock("../hooks/useAndroidBack", () => ({ useAndroidBack: vi.fn() }));
vi.mock("../brain/platform", () => ({ requestCalendarPermission: vi.fn() }));
vi.mock("../brain/quota", () => ({ snapshot: () => ({ benched: [] }) }));

beforeEach(() => {
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: true }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());

async function render(onClose) {
  let view;
  await act(async () => {
    view = create(<Settings initialPage="keys" sysInfo={{}} onClose={onClose} onSave={vi.fn()} />);
  });
  return view;
}
const note = (view) => view.root.findByProps({ className: "sp-foot-note" }).children.join("");
const back = () => useAndroidBack.mock.calls.at(-1)[1]();

it("closes at once with nothing changed", async () => {
  const onClose = vi.fn();
  const view = await render(onClose);
  await act(async () => view.root.findByProps({ "aria-label": "Close settings" }).props.onClick());
  expect(onClose).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("doesn't throw away a pasted key on the first Back, ✕ or tap outside", async () => {
  const onClose = vi.fn();
  const view = await render(onClose);
  const groq = view.root.findAll(
    (n) => n.type === "textarea" && /gsk_/.test(n.props.placeholder),
  )[0];
  await act(async () => groq.props.onChange({ target: { value: "gsk_new" } }));
  expect(note(view)).toBe("Unsaved changes");

  await act(async () => back());
  expect(onClose).not.toHaveBeenCalled();
  expect(note(view)).toMatch(/close again to discard/);
  // The second close means it.
  await act(async () => view.root.findByProps({ className: "settings-overlay" }).props.onClick());
  expect(onClose).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("finds a page by what's on it", async () => {
  const view = await render(vi.fn());
  const search = view.root.findByProps({ "aria-label": "Search settings" });
  const titles = () =>
    view.root
      .findAll((n) => n.type === "span" && n.props.className === "sp-nav-title")
      .map((n) => n.children.join(""));
  for (const [q, page] of [
    ["quota", "Routing & Quota"],
    ["mic", "Voice"],
    ["operator", "Autopilot"],
    ["folder", "Files"],
  ]) {
    await act(async () => search.props.onChange({ target: { value: q } }));
    expect(titles(), q).toContain(page);
  }
  await act(async () => view.unmount());
});
