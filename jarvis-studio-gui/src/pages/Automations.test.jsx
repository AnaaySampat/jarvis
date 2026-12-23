import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

// The phone's storage, there before the stores look for it.
vi.hoisted(() => {
  const kept = new Map();
  globalThis.localStorage = {
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => kept.set(k, String(v)),
    removeItem: (k) => kept.delete(k),
    clear: () => kept.clear(),
  };
});
const phone = vi.hoisted(() => ({
  reminders: [],
  missions: [],
  learning: { enabled: false, available: true, traces: [] },
}));
vi.mock("../brain/platform", async (original) => ({
  ...(await original()),
  reminderList: vi.fn(async () => phone.reminders),
}));
vi.mock("../brain/schedule/missions", async (original) => ({
  ...(await original()),
  listMissions: vi.fn(async () => phone.missions),
}));
const traces = vi.hoisted(() => ({
  setTracing: vi.fn(async () => ({ ok: true })),
  forgetTrace: vi.fn(async () => ({ ok: true })),
  forgetAllTraces: vi.fn(async () => ({ ok: true })),
  makePlaybookFromTrace: vi.fn(async () => ({ ok: true, workflow: { workflowId: "wf_t" } })),
}));
vi.mock("../brain/memory/operatorTraces", () => ({
  ...traces,
  traceStatus: async () => ({ ...phone.learning }),
  listTraces: async () => phone.learning.traces,
  assessTraces: (list) => list,
  defaultPlaybookName: (t) => t.goal,
}));
const recorder = vi.hoisted(() => ({ held: null, status: null }));
vi.mock("../hud/demoRecording", () => ({
  heldRecording: () => recorder.held,
  look: async () => recorder.status,
}));
vi.mock("../hud/TeachByShowing", () => ({ RecordDemonstration: () => <p>THE RECORDER</p> }));
vi.mock("../components/Sheet", () => import("./sheetForTests"));
import { setAtlasEnabled } from "../brain/memory/atlas";
import { listRoutines, saveRoutine } from "../brain/schedule/routines";
import Automations from "./Automations";
import { button, field, words } from "./readForTests";

const playbook = (over) => ({
  id: "wf_1",
  name: "Gym alarm",
  triggers: [],
  status: "promoted",
  verified: 3,
  app: "Clock",
  lines: ["Open Clock"],
  parameters: [],
  ...over,
});
const mission = (over) => ({
  id: "ms-1",
  objective: "Watch the timetable",
  success: "",
  time: "18:00",
  days: [0, 1, 2, 3, 4, 5, 6],
  sources: [{ kind: "calendar" }],
  until: "2027-01-15",
  callsPerTick: 1,
  created: 1,
  state: "active",
  lastRun: "",
  log: [],
  ...over,
});
let props;
const show = async (playbooks = []) => {
  let view;
  await act(async () => {
    view = create(<Automations open memory={{ playbooks }} {...props} />);
  });
  await act(() => new Promise((done) => setTimeout(done, 0)));
  return view;
};
const press = (view, name) =>
  act(async () => button(view, name).props.onClick({ preventDefault() {} }));
const type = (view, label, value) =>
  act(async () => field(view, label).props.onChange({ target: { value } }));
const submit = (view) =>
  act(async () =>
    view.root
      .findAllByType("form")
      .at(-1)
      .props.onSubmit({ preventDefault() {} }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("jarvis.android.routines.starters.v1", "true"); // no starter routines
  setAtlasEnabled(false);
  Object.assign(phone, {
    reminders: [],
    missions: [],
    learning: { enabled: false, available: true, traces: [] },
  });
  Object.assign(recorder, { held: null, status: null });
  props = {
    onClose: vi.fn(),
    onForget: vi.fn(),
    onMemoryChanged: vi.fn(),
    onSend: vi.fn(),
    runAction: vi.fn(async () => ({ ok: true, summary: "Done." })),
    nav: { home: vi.fn(), say: vi.fn(), skills: vi.fn() },
    status: "idle",
  };
});

it("groups everything by what starts it, a broken one first", async () => {
  saveRoutine({ name: "movie night", prompt: "Open Netflix", time: "", days: [] });
  saveRoutine({ name: "bedtime", prompt: "Turn on Do Not Disturb", time: "23:00", days: [] });
  saveRoutine({ name: "arrive", prompt: "Play music", time: "", days: [], at_home: true });
  phone.reminders = [{ id: "r1", text: "Take the lease", at: Date.now() + 9e8 }];
  phone.missions = [mission()];
  const view = await show([
    playbook(),
    playbook({ id: "wf_2", name: "My run", status: "disabled" }),
  ]);
  const said = words(view);
  const order = [
    "When you say it",
    "My run",
    "Stopped working",
    "Gym alarm",
    "Run movie night",
    "At a time",
    "Bedtime",
    "Take the lease",
    "When something happens",
    "I offer to run arrive",
    "Checked every day",
    "Watch the timetable",
    "How I learn",
  ].map((w) => said.indexOf(w));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(props.onMemoryChanged).toHaveBeenCalled();
});

it("invites the first one when there's nothing, but not while something couldn't be read", async () => {
  expect(button(await show(), "Make the first one")).toBeTruthy();
  phone.reminders = null;
  const view = await show();
  expect(words(view)).toContain("I couldn’t read your later reminders.");
  expect(button(view, "Make the first one")).toBeUndefined();
  phone.reminders = [];
  await press(view, "Try again");
  expect(words(view)).not.toContain("I couldn’t read");
});

it("cancels a later reminder only from its sheet, and shows what came of it", async () => {
  phone.reminders = [{ id: "r1", text: "Take the lease", at: Date.now() + 9e8 }];
  const view = await show();
  await press(view, "Take the lease");
  await press(view, "Keep it");
  expect(props.runAction).not.toHaveBeenCalled();
  props.runAction.mockResolvedValue({ ok: false, summary: "I couldn't cancel that." });
  await press(view, "Take the lease");
  await press(view, "Cancel it");
  expect(props.runAction).toHaveBeenCalledWith({ type: "reminder", do: "cancel", id: "r1" });
  expect(words(view)).toContain("I couldn't cancel that.");
});

it("runs a routine and goes home, or says why it didn't start", async () => {
  saveRoutine({ name: "movie night", prompt: "Open Netflix", time: "", days: [] });
  const view = await show();
  await press(view, "Run movie night");
  props.runAction.mockResolvedValueOnce({ ok: false, summary: "No such routine." });
  await press(view, "Run it now");
  expect(words(view)).toContain("No such routine.");
  expect(props.nav.home).not.toHaveBeenCalled();
  props.runAction.mockResolvedValueOnce({ ok: true, summary: "Open Netflix" });
  await press(view, "Run it now");
  expect(props.onSend.mock.calls[0][4]).toEqual({ routine: "movie night" });
  expect(props.nav.home).toHaveBeenCalled();
});

it("changes a routine's day and time from its sentence, asking for a time when it has none", async () => {
  saveRoutine({ name: "movie night", prompt: "Open Netflix", time: "", days: [] });
  const view = await show();
  await press(view, "Run movie night");
  await press(view, "Only when you ask");
  await press(view, "On weekdays");
  expect(listRoutines()[0].time).toBeFalsy(); // nothing saved until there's a time
  await type(view, "Time", "21:30");
  await submit(view);
  expect(listRoutines()[0]).toMatchObject({ name: "movie night", time: "21:30" });
  expect(words(view)).toContain("On weekdays at 21:30 I do this:");
  await press(view, "says it’s time");
  await press(view, "The weather and your day too");
  expect(listRoutines()[0].brief).toBe(true);
  await press(view, "On weekdays");
  await press(view, "When you get home");
  expect(listRoutines()[0]).toMatchObject({ trigger: "home" });
  expect(words(view)).toContain("Tap it and I do this:");
});

it("renames and deletes a routine", async () => {
  saveRoutine({ name: "movie night", prompt: "Open Netflix", time: "", days: [] });
  const view = await show();
  await press(view, "Run movie night");
  await press(view, "More");
  await press(view, "Rename it");
  await type(view, "Routine name", "film night");
  await submit(view);
  expect(listRoutines().map((r) => r.name)).toEqual(["film night"]);
  await press(view, "More");
  await press(view, "Delete it");
  expect(props.runAction).not.toHaveBeenCalled();
  await press(view, "Delete it");
  expect(props.runAction).toHaveBeenCalledWith({
    type: "routine",
    do: "remove",
    name: "film night",
  });
});

it("makes a routine at a time and opens it", async () => {
  const view = await show();
  await press(view, "Make the first one");
  await press(view, "A time");
  expect(button(view, "Save").props.disabled).toBe(true);
  await type(view, "Routine name", "wake up");
  await type(view, "Steps", "Read me the news");
  await submit(view);
  expect(listRoutines()[0]).toMatchObject({ name: "wake up", time: "08:00" });
  expect(button(view, "Run it now")).toBeTruthy();
});

it("puts the sentence for what only asking can set up in the bar", async () => {
  const view = await show();
  await press(view, "Make the first one");
  await press(view, "Something that happens");
  await press(view, "Someone messages you");
  expect(props.nav.say).toHaveBeenCalledWith("When Mum messages, remind me to ");
});

it("opens a recording that is waiting", async () => {
  recorder.status = { recording: true, finished: false };
  expect(words(await show())).toContain("THE RECORDER");
});

it("checks, stops and deletes a mission, and shows why a check couldn't run", async () => {
  phone.missions = [
    mission({
      log: [
        { date: "2026-12-22", at: 5, status: "failed", note: "No model answered.", report: "" },
      ],
    }),
  ];
  const view = await show();
  await press(view, "Watch the timetable");
  expect(words(view)).toContain("No model answered.");
  props.runAction.mockResolvedValueOnce({ ok: false, summary: "Today's check already ran." });
  await press(view, "Check now");
  expect(props.runAction).toHaveBeenLastCalledWith({ type: "mission", do: "check", match: "ms-1" });
  expect(words(view)).toContain("Today's check already ran.");
  for (const [row, go, what] of [
    ["Stop checking", "Stop checking", "stop"],
    ["Delete it", "Delete it", "delete"],
  ]) {
    await press(view, "More");
    await press(view, row);
    const before = props.runAction.mock.calls.length;
    await press(view, go);
    expect(props.runAction.mock.calls.length).toBe(before + 1);
    expect(props.runAction).toHaveBeenLastCalledWith({ type: "mission", do: what, match: "ms-1" });
  }
});

const task = (id, ok = true) => ({
  trace: { id, goal: `Find ${id}`, appLabel: "Contacts", finishedAt: 1 },
  compiled: {
    ok,
    steps: ["Open Contacts"],
    problems: ok ? [] : ["Step 1 isn't clear."],
    candidate: {},
  },
});

it("learns from tasks only as far as chosen, and asks before the kept ones go", async () => {
  phone.learning = { enabled: true, available: true, traces: [task("Nina")] };
  const view = await show();
  await press(view, "After a phone task");
  await press(view, "Learn to repeat it");
  expect(localStorage.getItem("jarvis.appAtlas.enabled")).toBe("1");
  expect(traces.setTracing).not.toHaveBeenCalled(); // the steps were kept already
  await press(view, "Forget how I did it");
  expect(traces.setTracing).not.toHaveBeenCalled();
  traces.setTracing.mockResolvedValueOnce({ ok: false, summary: "That didn't save." });
  await press(view, "Forget them");
  expect(traces.setTracing).toHaveBeenCalledWith(false);
  expect(words(view)).toContain("That didn't save.");
  expect(localStorage.getItem("jarvis.appAtlas.enabled")).toBe("1");
});

it("makes a kept task an automation, and says why another can't be one", async () => {
  phone.learning = { enabled: true, available: true, traces: [task("Nina"), task("Tom", false)] };
  const view = await show([
    playbook({ id: "wf_t", name: "Find Nina", status: "candidate", verified: 0 }),
  ]);
  await press(view, "After a phone task");
  await press(view, "Find Tom");
  expect(words(view)).toContain("I can’t repeat this yet");
  expect(button(view, "Save")).toBeUndefined();
  await press(view, "Close");
  await press(view, "Find Nina");
  await press(view, "Save");
  expect(traces.makePlaybookFromTrace.mock.calls[0].slice(1)).toEqual(["Find Nina", []]);
  expect(words(view)).toContain("Saved.");
});

it("shows notes in words as something it reads, and deletes them", async () => {
  const view = await show([
    playbook({ id: "d1", name: "pay rent", status: "draft", lines: ["Open the bank"] }),
  ]);
  await press(view, "Pay rent");
  expect(words(view)).toContain("I can’t run them by myself");
  await press(view, "Delete");
  await press(view, "Delete it");
  expect(props.onForget).toHaveBeenCalledWith("playbook", "d1");
});
