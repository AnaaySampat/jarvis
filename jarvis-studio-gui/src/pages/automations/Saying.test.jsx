import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  listPlaybooks: vi.fn(() => []),
  updatePlaybookDetails: vi.fn(() => ({ ok: true, summary: "Saved." })),
  retestWorkflow: vi.fn(() => ({ ok: true, summary: "back to learning" })),
  approveFromShadow: vi.fn(() => ({ ok: true, summary: "“send … to …” is on." })),
}));
vi.mock("../../brain/memory/proceduralLearning", () => store);
const replayWorkflow = vi.hoisted(() => vi.fn());
vi.mock("../../brain/memory/demonstration", () => ({ replayWorkflow }));
vi.mock("../../components/Sheet", () => import("../sheetForTests"));
import { setAtlasEnabled } from "../../brain/memory/atlas";
import { button, field, words } from "../readForTests";
import Saying from "./Saying";

const card = (over = {}) => ({
  id: "wf_1",
  name: "Gym alarm",
  app: "Clock",
  triggers: ["gym time"],
  status: "candidate",
  verified: 1,
  lines: ["Open Clock", "Tap “Add alarm”", "Type into “Label”: your alarm label"],
  parameters: [{ name: "alarm_label", type: "text", required: true }],
  ...over,
});
const show = async (over, props = {}) => {
  let view;
  await act(async () => {
    view = create(<Saying playbook={card(over)} now={1} onClose={() => {}} {...props} />);
  });
  return view;
};
const press = (view, name) => act(async () => button(view, name).props.onClick());
const type = (view, label, value) =>
  act(async () => field(view, label).props.onChange({ target: { value } }));
beforeEach(() => vi.clearAllMocks());

it("says how many test runs are left, and what to say once it's ready", async () => {
  const view = await show();
  expect(words(view)).toContain("One test run passed. Two more and you can just ask for it.");
  expect(words(view)).toContain("Then you can also say “gym time”.");
  expect(words(view)).toContain("Your alarm label, which I ask for each time");
  await act(async () =>
    view.update(<Saying playbook={card({ status: "promoted", verified: 3 })} />),
  );
  expect(words(view)).toContain("Ask for it and I do this, checking each step.");
  expect(button(view, "Run it now")).toBeTruthy();
});

it("asks what to type before a test, then shows each step as it goes and can stop", async () => {
  let run;
  replayWorkflow.mockImplementation(
    (id, values, opts) => new Promise((done) => (run = { id, values, opts, done })),
  );
  const onChanged = vi.fn();
  const view = await show({}, { onChanged });
  await press(view, "Test it");
  expect(replayWorkflow).not.toHaveBeenCalled();
  expect(button(view, "Start the test").props.disabled).toBe(true);
  await type(view, "alarm label", "swim bag");
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(run).toMatchObject({ id: "wf_1", values: { alarm_label: "swim bag" } });
  expect(run.opts.mode).toBe("trial");
  await act(async () => run.opts.onStep("Open Clock", true));
  const states = () => view.root.findAllByType("li").map((n) => n.props.className);
  expect(states()).toEqual(["is-done", "is-now", "is-todo"]);
  await press(view, "Stop");
  expect(run.opts.shouldStop()).toBe(true);
  await act(async () => run.done({ ok: false, summary: "Stopped." }));
  expect(words(view)).toContain("Stopped.");
  expect(onChanged).toHaveBeenCalled();
});

it("renames, and says why a name was refused", async () => {
  const onChanged = vi.fn();
  const view = await show({}, { onChanged });
  await press(view, "More");
  await press(view, "Change what you say");
  await type(view, "Name", "Leg day");
  await type(view, "Trigger phrases", "leg day, legs ,");
  const save = () =>
    act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  store.updatePlaybookDetails.mockReturnValueOnce({ ok: false, summary: "That name is taken." });
  await save();
  expect(words(view)).toContain("That name is taken.");
  expect(onChanged).not.toHaveBeenCalled();
  await save();
  expect(store.updatePlaybookDetails).toHaveBeenLastCalledWith("wf_1", "Leg day", [
    "leg day",
    "legs",
  ]);
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("shows where one that is off stopped, and tests it again or shows it again", async () => {
  store.listPlaybooks.mockReturnValue([
    {
      workflowId: "wf_1",
      status: "disabled",
      successHistory: [],
      failureHistory: [],
      driftHistory: [{ detail: "Tap “Add alarm”: it isn't there", detectedAt: 5 }],
    },
  ]);
  const onShowAgain = vi.fn();
  const view = await show({ status: "disabled", verified: 0 }, { onShowAgain });
  expect(words(view)).toContain("I’ve turned this off. I stopped at step 2: it isn't there.");
  expect(view.root.findAllByType("li").map((n) => n.props.className)).toEqual([
    "is-done",
    "is-bad",
    "is-todo",
  ]);
  await press(view, "Test it");
  expect(store.retestWorkflow).toHaveBeenCalledWith("wf_1");
  await press(view, "Show me again");
  expect(onShowAgain).toHaveBeenCalled();
});

it("still says why a run failed once that run has switched it off", async () => {
  const why = "Step 2 (Tap “Add alarm”) didn't have the expected result.";
  replayWorkflow.mockResolvedValueOnce({ ok: false, summary: why });
  let view;
  const off = () => view.update(<Saying playbook={card({ status: "disabled" })} onChanged={off} />);
  view = await show({ status: "promoted", parameters: [] }, { onChanged: () => off() });
  await press(view, "Run it now");
  expect(button(view, "Test it")).toBeTruthy();
  expect(words(view)).toContain(why);
});

it("deletes only after asking", async () => {
  const onDelete = vi.fn();
  const view = await show({}, { onDelete });
  await press(view, "More");
  await press(view, "Delete it");
  expect(onDelete).not.toHaveBeenCalled();
  expect(words(view)).toContain("Its 3 steps and its test runs go for good");
  await press(view, "Delete it");
  expect(onDelete).toHaveBeenCalledWith("wf_1");
});

it("turns a learned one on only from your tap, and never while learning is off", async () => {
  setAtlasEnabled(true);
  const learned = {
    template: "send {message} to {contact}",
    brink: "Send",
    atlas: { ready: false, why: "", promotable: false, matches: 2, observed: 3, heals: 0 },
  };
  const view = await show(learned);
  expect(words(view)).toContain("send … to …");
  expect(words(view)).toContain("2 of the last 3 times");
  expect(words(view)).toContain("I ask you before I press Send.");
  expect(button(view, "Turn it on")).toBeUndefined();
  expect(button(view, "Show me again")).toBeUndefined();

  const good = { ...learned, atlas: { ...learned.atlas, promotable: true, matches: 3 } };
  await act(async () => view.update(<Saying playbook={card(good)} />));
  await press(view, "Turn it on");
  expect(store.approveFromShadow).toHaveBeenCalledWith("wf_1");

  setAtlasEnabled(false);
  for (const status of ["candidate", "promoted"]) {
    await act(async () => view.update(<Saying playbook={card({ ...good, status })} />));
    expect(button(view, "Turn it on")).toBeUndefined();
    expect(words(view)).toContain("I don’t use this now");
  }
});
