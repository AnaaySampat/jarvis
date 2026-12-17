import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Settings from "./Settings";
import { useAndroidBack } from "../hooks/useAndroidBack";

vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("../hooks/useAndroidBack", () => ({ useAndroidBack: vi.fn() }));
vi.mock("../brain/platform", () => ({
  getGrantedFolder: () => null,
  pickGrantedFolder: vi.fn(),
  requestCalendarPermission: vi.fn(),
  requestNotificationAccess: vi.fn(),
}));
vi.mock("../brain/quota", () => ({ snapshot: () => ({ benched: [] }) }));
vi.mock("../brain/schedule/routines", () => ({ listRoutines: () => [] }));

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
  const groq = view.root.findAll((n) => n.type === "textarea" && /gsk_/.test(n.props.placeholder))[0];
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

it("finds updates, logs, export, the mic, the assistant gesture and earbuds by search", async () => {
  const view = await render(vi.fn());
  await act(async () => view.update(<Settings sysInfo={{}} onClose={vi.fn()} onSave={vi.fn()} />));
  const search = view.root.findByProps({ "aria-label": "Search settings" });
  const titles = () =>
    view.root
      .findAll((n) => n.type === "span" && n.props.className === "sp-nav-title")
      .map((n) => n.children.join(""));
  for (const [q, page] of [
    ["update", "Ecosystem Health"],
    ["logs", "Ecosystem Health"],
    ["export", "Ecosystem Health"],
    ["mic", "Voice"],
    ["assistant", "Voice"],
    ["earbuds", "Voice"],
  ]) {
    await act(async () => search.props.onChange({ target: { value: q } }));
    expect(titles(), q).toContain(page);
  }
  await act(async () => view.unmount());
});

it("keeps hands-free with earbuds off until it's switched on, then saves it", async () => {
  const onSave = vi.fn(async () => true);
  let view;
  await act(async () => {
    view = create(<Settings initialPage="voice" sysInfo={{}} onClose={vi.fn()} onSave={onSave} />);
  });
  const toggle = view.root.findByProps({ label: "Hands-free with earbuds" });
  expect(toggle.props.checked).toBe(false);
  expect(toggle.props.hint).toMatch(/talk over JARVIS to cut it off/);
  await act(async () => toggle.props.onChange(true));
  expect(note(view)).toBe("Unsaved changes");
  const save = view.root.findAll(
    (n) => n.type === "button" && n.props.className?.includes("sp-btn"),
  );
  await act(async () => save.find((b) => b.children.join("") === "Save changes").props.onClick());
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ hands_free: true }));
  await act(async () => view.unmount());
});
