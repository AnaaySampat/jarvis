import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ listMissions: vi.fn(async () => []) }));
vi.mock("../brain/schedule/missions", async (actual) => ({
  ...(await actual()),
  listMissions: store.listMissions,
}));
import MissionsWidget from "./MissionsWidget";

const NOW = Date.now();
const mission = (over = {}) => ({
  id: "ms-test-0001",
  objective: "Tell me if the coaching timetable changed",
  success: "",
  time: "20:00",
  days: [0, 1, 2, 3, 4, 5, 6],
  sources: [
    { kind: "messages", app: "WhatsApp", from: "Coaching group", keywords: ["timetable"] },
    { kind: "calendar" },
  ],
  until: "2099-01-15",
  callsPerTick: 1,
  created: NOW - 3 * 86_400_000,
  state: "active",
  lastRun: "2026-12-15",
  log: [
    {
      date: "2026-12-15",
      at: NOW - 86_400_000,
      status: "needs_attention",
      note: "The coach moved Friday's class to 18:30.",
      report: "Friday's class moved to 18:30.",
      code: "",
    },
    { date: "2026-12-16", at: NOW - 3_600_000, status: "started", note: "", report: "", code: "" },
  ],
  ...over,
});

const text = (view) => JSON.stringify(view.toJSON());
const textOf = (n) => (typeof n === "string" ? n : n.children.map(textOf).join(""));
const button = (view, label) =>
  view.root.findAll((n) => n.type === "button" && textOf(n).includes(label))[0];

async function render(runAction = vi.fn(async () => ({ ok: true, summary: "" }))) {
  let view;
  await act(async () => {
    view = create(<MissionsWidget runAction={runAction} />);
  });
  return { view, runAction };
}

beforeEach(() => vi.clearAllMocks());

it("says how to start one when there are none", async () => {
  store.listMissions.mockResolvedValue([]);
  const { view } = await render();
  expect(text(view)).toContain("before it starts");
});

it("says plainly when the phone's missions can't be read", async () => {
  store.listMissions.mockResolvedValue(null);
  const { view } = await render();
  expect(text(view)).toContain("Couldn't read the phone's missions.");
});

it("shows when it checks, what it reads, its last check and its log", async () => {
  store.listMissions.mockResolvedValue([mission()]);
  const { view } = await render();
  expect(text(view)).toContain("Every day at 20:00, until 15 Jan 2099");
  // A check left started an hour ago is interrupted, never progress.
  expect(text(view)).toContain("2026-12-16 · Interrupted");
  await act(async () => button(view, "Tell me if").props.onClick());
  expect(text(view)).toContain("WhatsApp messages from “Coaching group”");
  expect(text(view)).toContain("Needs you");
  expect(text(view)).toContain("moved Friday");
});

it("stops only on a second tap, through the dispatcher, and checks now on one", async () => {
  store.listMissions.mockResolvedValue([mission()]);
  const { view, runAction } = await render();
  await act(async () => button(view, "Tell me if").props.onClick());
  await act(async () => button(view, "Stop").props.onClick());
  expect(runAction).not.toHaveBeenCalled();
  await act(async () => button(view, "Tap again to stop").props.onClick());
  expect(runAction).toHaveBeenCalledWith({ type: "mission", do: "stop", match: "ms-test-0001" });
  await act(async () => button(view, "Check now").props.onClick());
  expect(runAction).toHaveBeenLastCalledWith({
    type: "mission",
    do: "check",
    match: "ms-test-0001",
  });
});

it("offers only Delete for a stopped one", async () => {
  store.listMissions.mockResolvedValue([mission({ state: "stopped", ended: NOW })]);
  const { view } = await render();
  expect(text(view)).toContain("Stopped");
  await act(async () => button(view, "Tell me if").props.onClick());
  expect(button(view, "Check now")).toBeUndefined();
  expect(button(view, "Delete")).toBeDefined();
});
