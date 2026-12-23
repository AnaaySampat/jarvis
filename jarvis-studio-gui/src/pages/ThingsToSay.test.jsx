import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("../components/Sheet", () => import("./sheetForTests"));
import { button, field, words } from "./readForTests";
import ThingsToSay from "./ThingsToSay";

const nav = { say: vi.fn(), home: vi.fn(), handsFree: vi.fn() };
const show = async (props) => {
  let view;
  await act(async () => {
    view = create(<ThingsToSay open nav={nav} {...props} />);
  });
  return view;
};
const press = (view, name) => act(async () => button(view, name).props.onClick());

it("puts the words in the bar as they would be typed", async () => {
  const view = await show();
  await press(view, "What’s on my agenda today?");
  expect(nav.say).toHaveBeenCalledWith("What's on my agenda today?");
});

it("says what a saying still needs, only while it does", async () => {
  const hud = { phone: { appControlOn: false } };
  expect(words(await show({ hud }))).toContain("I need app control for this one");
  expect(words(await show({ hud }))).toContain("Pair your PC under Devices first");
  const ready = words(await show({ hud: { phone: { appControlOn: true } }, pcPaired: true }));
  expect(ready).not.toMatch(/app control|Pair your PC/);
});

it("shows what was copied, a QR code, and why either couldn't be", async () => {
  const runAction = vi.fn(async () => ({ ok: false, summary: "The clipboard is empty." }));
  const view = await show({ runAction });
  await press(view, "What did I copy last?");
  expect(words(view)).toContain("The clipboard is empty.");
  await press(view, "Make a QR code");
  const make = () =>
    act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  await act(async () =>
    field(view, "QR code contents").props.onChange({ target: { value: "https://a.b" } }),
  );
  runAction.mockResolvedValueOnce({ ok: false, summary: "That's too long." });
  await make();
  expect(words(view)).toContain("That's too long.");
  runAction.mockResolvedValueOnce({ ok: true, data: { imageUrl: "data:x" } });
  await make();
  expect(view.root.findByType("img").props.alt).toBe("QR code for https://a.b");
});

it("opens reading, steps and gestures", async () => {
  const view = await show();
  for (const [name, args] of [
    ["Read to me", ["reading"]],
    ["Follow steps", ["cooking"]],
    ["Gestures", []],
  ]) {
    await press(view, name);
    expect(nav.handsFree).toHaveBeenLastCalledWith(...args);
  }
});
