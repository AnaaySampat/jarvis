import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("../components/Sheet", () => import("../pages/sheetForTests"));
const demo = vi.hoisted(() => ({
  replayWorkflow: vi.fn(),
  recordingStatus: vi.fn(),
  takeRecording: vi.fn(),
  cancelRecording: vi.fn(async () => {}),
  startRecording: vi.fn(async () => ({ ok: true })),
  listRecordableApps: vi.fn(async () => [
    { label: "Clock", packageName: "clock" },
    { label: "Maps", packageName: "maps" },
  ]),
  saveDemonstration: vi.fn(() => ({ ok: true, workflow: { workflowId: "wf_9" } })),
  compileDemonstration: vi.fn(() => ({ ok: true, steps: ["Open Clock"], problems: [] })),
}));
vi.mock("../brain/memory/demonstration", () => demo);
import { RecordDemonstration } from "./TeachByShowing";
import { button, field } from "../pages/readForTests";

const text = (view) => JSON.stringify(view.toJSON());

/** The native recorder: it hands a finished recording over once, and a slow page gets
 *  each answer late. */
const slowRecorder = ({ statusMs, takeMs }) => {
  demo.takeRecording.mockClear();
  let state = "recording";
  const later = (value, ms) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
  demo.recordingStatus.mockImplementation(() =>
    later({ recording: state === "recording", finished: state === "finished" }, statusMs),
  );
  demo.takeRecording.mockImplementation(() => {
    const had = state === "finished";
    if (had) state = "taken";
    return later(had ? { appLabel: "Clock", package: "clock", events: [] } : null, takeMs);
  });
  return { finish: () => (state = "finished") };
};
/** Time on the page in short steps, so what React does between two answers happens too. */
const pass = async (ms) => {
  for (let t = 0; t < ms; t += 100) await act(() => vi.advanceTimersByTimeAsync(100));
};
/** A recording waits outside the component until it's saved or discarded: leave none. */
const discardAny = async () => {
  let view;
  await act(async () => {
    view = create(<RecordDemonstration />);
  });
  const discard = button(view, "Discard");
  if (discard) await act(async () => discard.props.onClick());
  await act(async () => view.unmount());
};

it("keeps a finished recording when two looks at the recorder overlap", async () => {
  vi.useFakeTimers();
  try {
    const native = slowRecorder({ statusMs: 500, takeMs: 1200 });
    let view;
    await act(async () => {
      view = create(<RecordDemonstration />);
    });
    await pass(600);
    expect(text(view)).toContain("Recording. Do the task");
    native.finish();
    // The first look sees it finished and takes it; a second one, asked before the
    // recording arrives, would find nothing there.
    await pass(6000);
    expect(text(view)).not.toContain("Recording stopped");
    expect(view.root.findByProps({ "aria-label": "Name" }).props.value).toBe("Clock");
    expect(demo.takeRecording).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
  } finally {
    vi.useRealTimers();
    await discardAny();
  }
});

it("keeps a recording that arrives after Memory was closed", async () => {
  vi.useFakeTimers();
  try {
    const native = slowRecorder({ statusMs: 100, takeMs: 800 });
    native.finish();
    let view;
    await act(async () => {
      view = create(<RecordDemonstration />);
    });
    for (let i = 0; i < 20 && !demo.takeRecording.mock.calls.length; i++) await pass(100);
    expect(demo.takeRecording).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
    await pass(2000);
    await act(async () => {
      view = create(<RecordDemonstration />);
    });
    await pass(3000);
    expect(view.root.findByProps({ "aria-label": "Name" }).props.value).toBe("Clock");
    await act(async () => view.unmount());
  } finally {
    vi.useRealTimers();
    await discardAny();
  }
});

it("says so when a recording stopped without one to save", async () => {
  vi.useFakeTimers();
  try {
    demo.recordingStatus.mockResolvedValue({ recording: true, finished: false });
    let view;
    await act(async () => {
      view = create(<RecordDemonstration />);
    });
    await pass(1100);
    expect(text(view)).toContain("Recording. Do the task");
    demo.recordingStatus.mockResolvedValue({ recording: false, finished: false });
    await pass(1100);
    expect(text(view)).toContain("Recording stopped.");
    await act(async () => view.unmount());
  } finally {
    vi.useRealTimers();
  }
});

const settled = async (props) => {
  let view;
  await act(async () => {
    view = create(<RecordDemonstration {...props} />);
  });
  await act(async () => {});
  return view;
};

it("starts only once an app is picked, and says why it couldn't", async () => {
  demo.recordingStatus.mockResolvedValue({ recording: false, finished: false });
  demo.startRecording.mockResolvedValueOnce({ ok: false, summary: "Turn app control on first." });
  const view = await settled();
  expect(button(view, "Start recording").props.disabled).toBe(true);
  await act(async () => button(view, "Maps").props.onClick());
  await act(async () => button(view, "Start recording").props.onClick());
  expect(demo.startRecording).toHaveBeenCalledWith("maps");
  expect(text(view)).toContain("Turn app control on first.");
  await act(async () => view.unmount());
});

it("keeps the name and phrases of an automation shown again, and saves under them", async () => {
  demo.recordingStatus.mockResolvedValue({ recording: false, finished: true });
  demo.takeRecording.mockResolvedValue({ appLabel: "Clock", package: "clock", events: [] });
  const onSaved = vi.fn();
  const again = { name: "Gym alarm", app: "Clock", triggers: ["gym time"] };
  const view = await settled({ again, onSaved });
  expect(field(view, "Name").props.value).toBe("Gym alarm");
  await act(async () => button(view, "Save").props.onClick());
  expect(demo.saveDemonstration.mock.calls[0].slice(1)).toEqual(["Gym alarm", ["gym time"]]);
  expect(onSaved).toHaveBeenCalledWith("wf_9");
  await act(async () => view.unmount());
});

it("shows the step it couldn't learn, saves nothing, and records again", async () => {
  demo.recordingStatus.mockResolvedValue({ recording: false, finished: true });
  demo.takeRecording.mockResolvedValue({ appLabel: "Clock", package: "clock", events: [] });
  demo.compileDemonstration.mockReturnValue({
    ok: false,
    steps: ["Open Clock", "Tap an unnamed control"],
    problems: ["Step 2 tapped a control with no name."],
  });
  const view = await settled();
  expect(text(view)).toContain("Tapped a control with no name.");
  expect(text(view)).toContain("Nothing was saved.");
  expect(button(view, "Save")).toBeUndefined();
  demo.recordingStatus.mockResolvedValue({ recording: false, finished: false });
  await act(async () => button(view, "Record again").props.onClick());
  expect(text(view)).toContain("Which app?");
  await act(async () => view.unmount());
});
