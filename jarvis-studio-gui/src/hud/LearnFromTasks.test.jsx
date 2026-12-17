import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const traces = vi.hoisted(() => ({
  traceStatus: vi.fn(),
  setTracing: vi.fn(async () => ({ ok: true })),
  listTraces: vi.fn(async () => []),
  assessTraces: vi.fn(() => []),
  coverageLine: vi.fn(() => "1 of 2 recent phone tasks could become a playbook."),
  defaultPlaybookName: vi.fn((t) => t.goal),
  forgetTrace: vi.fn(async () => ({ ok: true })),
  forgetAllTraces: vi.fn(async () => ({ ok: true })),
  makePlaybookFromTrace: vi.fn(async () => ({
    ok: true,
    summary: "Registered",
    problems: [],
    workflow: { workflowId: "wf_9" },
  })),
}));
vi.mock("../brain/memory/operatorTraces", () => traces);
import { LearnFromTasks } from "./LearnFromTasks";
import { atlasEnabled, setAtlasEnabled } from "../brain/memory/atlas";

const text = (view) => JSON.stringify(view.toJSON());
const button = (view, label) =>
  view.root.findAll((n) => n.type === "button" && JSON.stringify(n.children).includes(label))[0];
const item = (id, ok) => ({
  trace: { id, goal: `goal ${id}`, appLabel: "Contacts", finishedAt: 0 },
  compiled: ok
    ? { ok, problems: [], steps: ["Open Contacts", "Tap the “name” row that says your search"] }
    : { ok, problems: ["Step 1 needed your OK when JARVIS did it."], steps: ["Open Contacts"] },
});

async function render(props = {}) {
  let view;
  await act(async () => {
    view = create(<LearnFromTasks {...props} />);
  });
  return view;
}

beforeEach(() => vi.clearAllMocks());

it("shows nothing off the phone", async () => {
  traces.traceStatus.mockResolvedValue({ enabled: false, count: 0, available: false });
  expect((await render()).toJSON()).toBeNull();
});

it("is a switch, off until turned on, that says what it keeps", async () => {
  traces.traceStatus.mockResolvedValue({ enabled: false, count: 0, available: true });
  const view = await render();
  const [box] = view.root.findAllByProps({ type: "checkbox" });
  expect(box.props.checked).toBe(false);
  expect(text(view)).toContain(
    "what you asked for and which controls it used, never the text it typed",
  );
  expect(traces.listTraces).not.toHaveBeenCalled();
  await act(async () => box.props.onChange({ target: { checked: true } }));
  expect(traces.setTracing).toHaveBeenCalledWith(true);
});

it("has an App Atlas switch, off until turned on, that turns learning on with it", async () => {
  setAtlasEnabled(false);
  traces.traceStatus.mockResolvedValue({ enabled: false, count: 0, available: true });
  const view = await render();
  const atlas = view.root.findAllByProps({ type: "checkbox" })[1];
  expect(atlas.props.checked).toBe(false);
  expect(text(view)).toContain("asks you before it presses Send, never pays");
  await act(async () => atlas.props.onChange({ target: { checked: true } }));
  expect(atlasEnabled()).toBe(true);
  expect(traces.setTracing).toHaveBeenCalledWith(true);
  expect(text(view)).toContain("No skills yet");
  await act(async () =>
    view.root
      .findAllByProps({ type: "checkbox" })[1]
      .props.onChange({ target: { checked: false } }),
  );
  expect(atlasEnabled()).toBe(false);
});

it("lists kept tasks, makes a playbook from one, and says why another can't be", async () => {
  traces.traceStatus.mockResolvedValue({ enabled: true, count: 2, available: true });
  traces.assessTraces.mockReturnValue([item("a", true), item("b", false)]);
  const onSaved = vi.fn();
  const view = await render({ onSaved });
  expect(text(view)).toContain("1 of 2 recent phone tasks");
  await act(async () => button(view, "Show 2").props.onClick());
  expect(text(view)).toContain("goal a");

  await act(async () => button(view, "Why not").props.onClick());
  expect(text(view)).toContain("needed your OK");

  await act(async () => button(view, "Make playbook").props.onClick());
  expect(text(view)).toContain("row that says your search");
  await act(async () => button(view, "Save").props.onClick());
  expect(traces.makePlaybookFromTrace).toHaveBeenCalledWith(
    expect.objectContaining({ id: "a" }),
    "goal a",
    [],
  );
  expect(onSaved).toHaveBeenCalledWith("wf_9");

  await act(async () => button(view, "Forget all").props.onClick());
  expect(traces.forgetAllTraces).toHaveBeenCalled();
});
