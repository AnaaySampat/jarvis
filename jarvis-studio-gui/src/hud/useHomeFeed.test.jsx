import { useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  reminderList: vi.fn(),
  missionList: vi.fn(),
  decisionList: vi.fn(),
}));
// There before the stores load: they pick their storage then.
const kept = vi.hoisted(() => {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  return map;
});
vi.mock("../brain/platform", async (importOriginal) => ({
  ...(await importOriginal()),
  ...native,
}));
vi.mock("../brain/decisions", () => ({ collectDecisions: vi.fn(async () => []) }));
import { runSchedule } from "../brain/schedule/store";
import { useActivityTimers } from "../gestures/timers";
import { useHomeFeed } from "./useHomeFeed";

const NOW = new Date(2026, 11, 23, 17, 40, 30).getTime();
let doc;
let view;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  kept.clear();
  doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", doc);
  native.reminderList.mockReset().mockResolvedValue([]);
  native.missionList.mockReset().mockResolvedValue({ ok: true, missions: [] });
  native.decisionList.mockReset().mockResolvedValue([]);
});
afterEach(async () => {
  await act(async () => view?.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const agenda = (rows) =>
  kept.set("jarvis.android.schedule.v1", JSON.stringify({ wednesday: rows }));
const row = (time, task) => ({ time, task, date: "2026-12-23" });

async function home(props = {}) {
  const seen = { feed: null, draws: 0 };
  function Probe(p) {
    seen.feed = useHomeFeed({ toFix: [], routines: [], ...p });
    seen.draws++;
    return null;
  }
  await act(async () => {
    view = create(<Probe {...props} />);
  });
  seen.redraw = (p) => act(async () => view.update(<Probe {...props} {...p} />));
  seen.labels = () => seen.feed.events.map((e) => e.label);
  return seen;
}
const pass = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

it("reads nothing and says nothing when it isn't the phone's home", async () => {
  const h = await home({ enabled: false, weather: { temp: 3 } });
  await pass(5 * 60_000);
  expect(h.feed).toMatchObject({ lines: [], events: [], needs: [], task: null });
  expect(h.feed.waiting.rows).toEqual([]);
  for (const read of Object.values(native)) expect(read).not.toHaveBeenCalled();
});

it("drops an event the minute it comes, and reads the phone once a minute", async () => {
  agenda([row("17:42", "Tea"), row("18:00", "Call Nina")]);
  const h = await home();
  expect(h.labels()).toEqual(["Tea", "Call Nina"]);
  await pass(29_000); // 17:40:59
  expect(native.reminderList).toHaveBeenCalledTimes(1);
  await pass(61_500);
  expect(h.labels()).toEqual(["Call Nina"]);
  expect(native.reminderList).toHaveBeenCalledTimes(3);
});

it("shows a change to the agenda at once", async () => {
  const h = await home();
  expect(h.feed.lines).toEqual(["Good evening.", "What can I do for you?"]);
  await act(async () => void runSchedule({ do: "add", day: "today", time: "18:00", task: "Gym" }));
  expect(h.labels()).toEqual(["Gym"]);
});

it("stops while JARVIS is hidden and catches up when it comes back", async () => {
  agenda([row("18:00", "Call Nina")]);
  const h = await home();
  doc.visibilityState = "hidden";
  await act(async () => void doc.dispatchEvent(new Event("visibilitychange")));
  await pass(60 * 60_000);
  expect(native.reminderList).toHaveBeenCalledTimes(1);
  doc.visibilityState = "visible";
  await act(async () => void doc.dispatchEvent(new Event("visibilitychange")));
  expect(h.feed.now).toBeGreaterThan(NOW + 59 * 60_000);
  expect(h.feed.events).toEqual([]);
});

it("stops while something covers the home, and catches up when it's gone", async () => {
  agenda([row("17:42", "Tea"), row("23:00", "Bed")]);
  const h = await home({ paused: true });
  await pass(10 * 60_000);
  expect(native.reminderList).not.toHaveBeenCalled();
  expect(h.labels()).toEqual(["Tea", "Bed"]);
  // What waits is read all the same: its sheet is one of the things that cover the home.
  expect(native.decisionList.mock.calls.length).toBeGreaterThan(30);
  await h.redraw({ paused: false });
  expect(h.labels()).toEqual(["Bed"]);
  expect(native.reminderList).toHaveBeenCalledTimes(1);
});

it("shows a timer as it starts and lets it go the second it is up", async () => {
  const host = {
    startTimer: async ({ token, seconds, label }) => ({
      ok: true,
      timers: [
        { id: token, seconds, label, deadline: Date.now() + seconds * 1000, state: "running" },
      ],
    }),
    cancelTimer: async () => ({ ok: true }),
  };
  let timers;
  function Activity() {
    const t = useActivityTimers(host);
    useEffect(() => {
      timers = t;
    });
    return null;
  }
  const h = await home();
  let activity;
  await act(async () => {
    activity = create(<Activity />);
  });
  await act(async () => void (await timers.start(10, "Boil")));
  expect(h.labels()).toEqual(["Boil"]); // 17:40:30, long before the minute
  await pass(9_000);
  expect(h.labels()).toEqual(["Boil"]);
  await pass(1_100); // 17:40:40
  expect(h.labels()).toEqual([]);
  await act(async () => void (await timers.start(60, "Rest")));
  expect(h.labels()).toEqual(["Rest"]);
  await act(async () => void (await timers.cancel(timers.timers[0].id)));
  expect(h.labels()).toEqual([]);
  await act(async () => activity.unmount());
});

it("keeps what it had when the phone can't be read, and never throws", async () => {
  native.reminderList.mockResolvedValueOnce([{ id: "r", text: "Bins", at: NOW + 3_600_000 }]);
  const h = await home();
  expect(h.labels()).toEqual(["Bins"]);
  native.reminderList.mockResolvedValue(null);
  native.missionList.mockRejectedValueOnce(new Error("no plugin"));
  await pass(60_000);
  expect(h.labels()).toEqual(["Bins"]);
  kept.set("jarvis.android.schedule.v1", "{not json");
  kept.set("jarvis.activity.timers.v1", '{"a":1}');
  await pass(60_000);
  expect(h.labels()).toEqual(["Bins"]);
});

it("an older read that answers late doesn't undo a newer one", async () => {
  let late;
  native.reminderList
    .mockReturnValueOnce(new Promise((r) => (late = r)))
    .mockResolvedValue([{ id: "r", text: "New", at: NOW + 3_600_000 }]);
  const h = await home();
  await pass(60_000);
  await act(async () => late([{ id: "o", text: "Old", at: NOW + 3_600_000 }]));
  expect(h.labels()).toEqual(["New"]);
});

it("doesn't draw itself again and again on new arrays with the same things in them", async () => {
  const h = await home({ weather: { temp: 12, condition: "—" } });
  const before = h.draws;
  await h.redraw({ routines: [], toFix: [] });
  expect(h.draws - before).toBe(1);
  await pass(20_000); // the empty Waiting list is read, and nothing changed
  expect(h.draws - before).toBe(1);
});

it("lets go of weather that stopped coming", async () => {
  const h = await home({ weather: { temp: 12, condition: "—" } });
  expect(h.feed.lines[1]).toBe("It's 12°.");
  await pass(100 * 60_000);
  expect(h.feed.lines[1]).toBe("What can I do for you?");
  await h.redraw({ weather: { temp: 9, condition: "—" } });
  expect(h.feed.lines[1]).toBe("It's 9°.");
});

it("puts a parked send before what setup is missing", async () => {
  native.decisionList.mockResolvedValue([
    { id: "d", kind: "message", title: "Send?", createdAt: NOW, expiresAt: NOW + 7_200_000 },
  ]);
  const onOpenWaiting = vi.fn();
  const toFix = [{ label: "Model", need: "Offline", problem: "offline", onClick: vi.fn() }];
  const h = await home({ onOpenWaiting, toFix });
  expect(h.feed.needs.map((n) => n.kind)).toEqual(["waiting", "setup"]);
  expect(h.feed.needs[0].left).toBeCloseTo(1, 1);
  expect(h.feed.lines[1]).toMatch(/offline/);
  h.feed.needs[0].open();
  expect(onOpenWaiting).toHaveBeenCalledWith("d");
});
