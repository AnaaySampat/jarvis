import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const eventLogQuery = vi.hoisted(() => vi.fn(async () => ({ ok: true, items: [], on: {} })));
vi.mock("../brain/platform", async (real) => ({ ...(await real()), eventLogQuery }));
vi.mock("../components/Sheet", () => import("./sheetForTests"));
import { button, words } from "./readForTests";
import Today from "./Today";

const kept = new Map();
vi.stubGlobal("localStorage", {
  getItem: (k) => kept.get(k) ?? null,
  setItem: (k, v) => void kept.set(k, String(v)),
  removeItem: (k) => void kept.delete(k),
});
const NOW = new Date(2026, 11, 23, 17, 24).getTime();
const agenda = {
  wednesday: [{ time: "18:00", task: "Call Nina", date: "2026-12-23" }],
};
const task = (more) => ({
  id: "workflow:w1",
  source: "workflow",
  workflowId: "w1",
  goal: "Save this as a note",
  status: "failed",
  failed: ["The Save button wasn’t there."],
  updatedAt: new Date(NOW - 36e5).toISOString(),
  items: [],
  ...more,
});
const props = (over = {}) => ({
  open: true,
  onClose: vi.fn(),
  nav: { say: vi.fn(), automations: vi.fn(), conversation: vi.fn() },
  hud: { feed: { sources: { agenda }, needs: [], now: NOW } },
  tasks: [],
  timings: [],
  taskActions: {
    onClear: vi.fn(),
    onStopTask: vi.fn(),
    onStopAll: vi.fn(),
    onCheckWorkflow: vi.fn(async () => ({
      ok: true,
      canResume: true,
      token: "t1",
      summary: "One step is left.",
    })),
    onResumeWorkflow: vi.fn(async () => "Done now."),
  },
  runAction: vi.fn(async () => ({ ok: true, summary: "Added." })),
  ...over,
});
const show = async (p) => {
  let view;
  await act(async () => {
    view = create(<Today {...p} />);
  });
  return view;
};
const press = (view, name) => act(async () => button(view, name).props.onClick());
beforeEach(() => kept.clear());

it("shows nothing and reads nothing while it is closed", async () => {
  eventLogQuery.mockClear();
  const view = await show(props({ open: false }));
  expect(view.toJSON()).toBeNull();
  expect(eventLogQuery).not.toHaveBeenCalled();
});

it("adds to the day through the one way to run an action, and shows why it couldn't", async () => {
  const p = props({
    runAction: vi.fn(async () => ({ ok: false, summary: "That time has passed." })),
  });
  const view = await show(p);
  await press(view, "Add");
  const what = view.root.findByProps({ id: "td-what" });
  await act(async () => what.props.onChange({ target: { value: "Gym" } }));
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(p.runAction).toHaveBeenCalledWith(
    expect.objectContaining({ type: "schedule", do: "add", day: "today", task: "Gym" }),
    { quiet: true },
  );
  expect(words(view)).toContain("That time has passed.");
});

it("asks before it takes something off the day", async () => {
  const p = props();
  const view = await show(p);
  await press(view, "Call Nina");
  await press(view, "Remove it");
  expect(p.runAction).not.toHaveBeenCalled();
  expect(words(view)).toContain("Remove “Call Nina”?");
  await press(view, "Remove it");
  expect(p.runAction).toHaveBeenCalledWith(
    expect.objectContaining({ type: "schedule", do: "remove" }),
    { quiet: true },
  );
});

it("stops the task on its card, or all of them", async () => {
  const p = props({ tasks: [task({ status: "running", failed: [] })] });
  const view = await show(p);
  await press(view, "Stop everything");
  expect(p.taskActions.onStopAll).toHaveBeenCalled();
  expect(p.taskActions.onStopTask).not.toHaveBeenCalled();
  const stop = view.root.findAll((n) => n.type === "button" && n.children[0] === "Stop")[0];
  await act(async () => stop.props.onClick());
  expect(p.taskActions.onStopTask).toHaveBeenCalledWith("workflow:w1");
});

it("does the rest of a task only after checking what happened", async () => {
  const p = props({
    tasks: [task({ status: "suspended", canCheck: true, completed: ["Sent it."] })],
  });
  const view = await show(p);
  await press(view, "Save this as a note");
  await press(view, "Check what happened");
  expect(p.taskActions.onCheckWorkflow).toHaveBeenCalledWith(p.tasks[0]);
  expect(p.taskActions.onResumeWorkflow).not.toHaveBeenCalled();
  await press(view, "Do the rest");
  expect(p.taskActions.onResumeWorkflow).toHaveBeenCalledWith(p.tasks[0], "t1");
  expect(words(view)).toContain("Done now.");
});
