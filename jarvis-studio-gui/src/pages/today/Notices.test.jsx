import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  status: null,
  closeNotice: vi.fn(async () => true),
  planNotice: vi.fn(async () => "in"),
  seenNotices: vi.fn(async () => {}),
  setNotices: vi.fn(async () => ({ ok: true })),
  syncNotices: vi.fn(async () => {}),
}));
vi.mock("../../brain/notice/store", () => ({
  ...store,
  noticeStatus: () => store.status,
  onNotices: () => () => {},
}));
vi.mock("../../components/Sheet", () => import("../sheetForTests"));
import { button, words } from "../readForTests";
import Notices from "./Notices";
import { countLine, noticeLine } from "./noticeWords";

const notice = (kind, act, more) => ({
  key: `${kind}:1`,
  kind,
  parts: [],
  title: `About ${kind}`,
  text: "What it says.",
  button: "Do it",
  why: ["Vectors is at 7:30."],
  act,
  ...more,
});
const status = (more) => ({
  ok: true,
  card: [],
  yes: [],
  off: [],
  quieted: [],
  lead: 60,
  counts: [],
  notifications: true,
  ...more,
});
let view;
const runAction = vi.fn(async () => ({ ok: true, summary: "" }));
const onToday = vi.fn();
const show = (s) =>
  act(async () => {
    store.status = s;
    view = create(<Notices open onClose={vi.fn()} runAction={runAction} onToday={onToday} />);
  });
const press = (name) => act(async () => button(view, name).props.onClick());

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => view?.unmount());
  vi.useRealTimers();
});

it("asks Clock for the alarm without a chat about it, and never says it is set", async () => {
  await show(status({ card: [notice("alarm", { do: "alarm", at: 1440 * 20_000 + 390 })] }));
  expect(words(view)).toContain("Vectors is at 7:30.");
  expect(store.seenNotices).toHaveBeenCalledTimes(1);
  await press("Do it");
  expect(runAction).toHaveBeenCalledWith(
    { type: "clock", do: "alarm", hour: 6, minute: 30 },
    { quiet: true },
  );
  expect(words(view)).toContain("I asked Clock for it");
  // The phone is asked again once Clock has had its time.
  expect(store.syncNotices).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(1500));
  expect(store.syncNotices).toHaveBeenCalledTimes(2);

  runAction.mockResolvedValueOnce({ ok: false, summary: "Clock didn't open." });
  await press("Do it");
  expect(words(view)).toContain("Clock didn't open.");
});

it("puts revision in the days, or says the hour went", async () => {
  await show(status({ card: [notice("revise", { do: "revise", blocks: [] })] }));
  await press("Do it");
  expect(words(view)).toContain("It’s in your days now.");
  store.planNotice.mockResolvedValueOnce("partly");
  await press("Do it");
  expect(words(view)).toContain("Part of it is in your days now.");
  store.planNotice.mockRejectedValueOnce(new Error("full"));
  await press("Do it");
  expect(words(view)).toContain("That didn’t work.");
  store.planNotice.mockResolvedValueOnce("taken");
  await press("Do it");
  expect(words(view)).toContain("That hour is taken now");
});

it("an overlap is opened on Today, and Not needed is told to the phone", async () => {
  const n = notice("overlap", { do: "open" });
  await show(status({ card: [n] }));
  await press("Not needed");
  expect(store.closeNotice).toHaveBeenLastCalledWith(n, "no");
  store.closeNotice.mockResolvedValueOnce(false);
  await press("Not needed");
  expect(words(view)).toContain("Your phone didn’t take that.");
  await press("Open Today");
  expect(store.closeNotice).toHaveBeenLastCalledWith(n, "opened");
  expect(onToday).toHaveBeenCalled();
});

it("says once what it stopped telling, and each kind can be switched", async () => {
  await show(status({ off: ["overlap"], quieted: ["overlap"], notifications: false }));
  expect(words(view)).toContain("so I stopped: Two things at once");
  expect(words(view)).toContain("notifications are off");
  expect(store.setNotices).toHaveBeenCalledWith("told");
  expect(button(view, "Two things at once").props["aria-checked"]).toBe(false);
  await press("Two things at once");
  expect(store.setNotices).toHaveBeenLastCalledWith("on", "overlap");
  await press("Alarm before the first class");
  await press("2 hours");
  expect(store.setNotices).toHaveBeenLastCalledWith("lead", "", 120);
});

it("doesn't claim that nothing is wrong when the phone said nothing", async () => {
  await show(null);
  expect(words(view)).toContain("I couldn’t ask your phone what I noticed.");
  expect(button(view, "Two things at once")).toBeUndefined();
});

it("counts in plain words", () => {
  expect(countLine({ shown: 0 })).toBe("");
  expect(countLine({ shown: 1, acted: 1, no: 0, ignored: 0, level: "rings" })).toBe(
    "Told you once in 60 days, you used 1",
  );
  expect(countLine({ shown: 4, acted: 0, no: 3, ignored: 1, level: "card" })).toBe(
    "Told you 4 times in 60 days, 3 not needed, 1 ignored. Only at home now.",
  );
  expect(noticeLine(null)).toBe("Alarms, tests and clashes I tell you about");
  expect(noticeLine(status({ card: [notice("alarm", {})] }))).toBe("About alarm");
  expect(noticeLine(status({ off: ["alarm", "revise", "overlap", "timetable"] }))).toBe("Off");
});
