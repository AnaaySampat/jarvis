/* Hands-free on the phone: which page it opens on, the way to stop the camera from the home, and
   that nothing a hand does counts while gestures are being set up. */
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { ACTIONS, defaults } from "../../gestures/engine";
import { button } from "../readForTests";
import HandsFree from "./HandsFree";
import { doesWhat, responseName, seen, usesFor } from "./handWords";

vi.mock("../../components/Sheet", () => import("../sheetForTests"));

const controls = (extra = {}) => ({
  config: { ...defaults(), reader: "", steps: "" },
  status: { running: false, starting: false, summary: "", idle: true },
  camera: {},
  supported: true,
  busy: false,
  paused: false,
  practice: false,
  blocked: false,
  calibrating: false,
  message: "",
  history: [],
  bookmarks: [],
  page: 0,
  step: 0,
  practicePassed: [],
  availability: {},
  timers: { timers: [], now: 0, busy: false },
  start: vi.fn(),
  stop: vi.fn(),
  act: vi.fn(),
  setPaused: vi.fn(),
  setPractice: vi.fn(),
  setPracticeTarget: vi.fn(),
  switchMode: vi.fn(),
  openActivity: vi.fn(),
  changeConfig: vi.fn(),
  calibrate: vi.fn(),
  cancelCalibration: vi.fn(),
  ...extra,
});
const running = { running: true, starting: false, summary: "" };
async function show(props) {
  let view;
  await act(async () => (view = create(<HandsFree open at="" onClose={vi.fn()} {...props} />)));
  return view;
}
const press = (view, name) => act(async () => button(view, name).props.onClick());
const titles = (view) => view.root.findAllByType("h1").map((h) => h.children.join(""));

it("opens on what was asked for, and Back leaves from there", async () => {
  const onClose = vi.fn();
  const view = await show({ controls: controls(), at: "reading", onClose });
  expect(titles(view)).toEqual(["Read to me"]);
  await press(view, "Close");
  expect(onClose).toHaveBeenCalledOnce();
  await act(async () => view.unmount());

  const root = await show({ controls: controls(), onClose });
  await press(root, "Follow steps");
  expect(titles(root)).toEqual(["Hands-free", "Follow steps"]);
  await press(root, "Close");
  expect(titles(root)).toEqual(["Hands-free"]);
  await act(async () => root.unmount());
});

it("shut, says so on the home only while the camera runs, and stops it there", async () => {
  const off = await show({ controls: controls(), open: false });
  expect(off.toJSON()).toBeNull();
  await act(async () => off.unmount());

  const live = controls({ status: running });
  const view = await show({ controls: live, open: false });
  await press(view, "Pause");
  expect(live.setPaused).toHaveBeenCalledWith(true);
  await press(view, "Stop");
  expect(live.stop).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("pauses a running session while poses are set up, and puts it back as it was", async () => {
  const live = controls({ status: running });
  const view = await show({ controls: live });
  expect(live.setPaused).not.toHaveBeenCalled();
  await press(view, "What each pose does");
  expect(live.setPaused).toHaveBeenLastCalledWith(true);
  await press(view, "Close");
  expect(live.setPaused).toHaveBeenLastCalledWith(false);
  expect(live.stop).not.toHaveBeenCalled();
  await act(async () => view.unmount());
});

it("turns a camera that was started to practise off again", async () => {
  let view = await show({ controls: controls() });
  await press(view, "What each pose does");
  const live = controls({ status: running, practice: true });
  await act(async () => view.update(<HandsFree open at="" onClose={vi.fn()} controls={live} />));
  await press(view, "Close");
  expect(live.setPractice).toHaveBeenCalledWith(false);
  expect(live.stop).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("tries a pose with its target set before the camera opens, so nothing it does counts", async () => {
  const order = [];
  const c = controls({
    setPractice: vi.fn((on) => order.push(["practice", on])),
    setPracticeTarget: vi.fn((pose) => order.push(["target", pose])),
    start: vi.fn(() => order.push(["start"])),
  });
  const view = await show({ controls: c });
  await press(view, "What each pose does");
  await press(view, "Open palm");
  await press(view, "Try it, with nothing happening");
  await press(view, "Start the camera");
  expect(order).toEqual([["practice", true], ["target", "OPEN_PALM"], ["start"]]);
  await act(async () => view.unmount());
});

it("changes one pose for one use, and leaves every other alone", async () => {
  const c = controls();
  const view = await show({ controls: c });
  await press(view, "What each pose does");
  await press(view, "Open palm");
  await press(view, "Nothing");
  const patch = c.changeConfig.mock.calls[0][0];
  const next = typeof patch === "function" ? patch(c.config) : { ...c.config, ...patch };
  expect(next.bindings.voice).toEqual({ ...c.config.bindings.voice, OPEN_PALM: "none" });
  expect({ ...next.bindings, voice: null }).toEqual({ ...c.config.bindings, voice: null });
  await act(async () => view.unmount());
});

it("has a plain name for every action and use, and says what the camera sees", () => {
  for (const action of Object.keys(ACTIONS)) expect(doesWhat(action), action).not.toBe("");
  const config = defaults();
  expect(usesFor(config).map((u) => u.value)).toContain(config.mode);
  // The mode in use is always offered, also one that is otherwise not.
  expect(usesFor({ ...config, mode: "accessibility" }).map((u) => u.value)).toContain(
    "accessibility",
  );
  expect(responseName(config)).not.toBe("Your own");
  expect(responseName({ ...config, holdMs: 777 })).toBe("Your own");
  const see = (recognition, more) =>
    seen({ ...controls({ status: running }), recognition, ...more });
  expect(see({ pose: "FIST" })).toMatch(/turning the camera off/);
  expect(see({ pose: "OPEN_PALM" })).toBe("Open palm: stop talking");
  expect(see({ pose: "OPEN_PALM" }, { practice: true })).toBe("I see: open palm");
  expect(see({ pose: "OPEN_PALM" }, { paused: true })).toMatch(/paused/);
});
