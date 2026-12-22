import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  updatePlaybookDetails: vi.fn(() => ({ ok: true, summary: "Saved." })),
  retestWorkflow: vi.fn(() => ({ ok: true, summary: "back to learning" })),
  approveFromShadow: vi.fn(() => ({ ok: true, summary: "“send … to …” is on." })),
}));
vi.mock("../brain/memory/proceduralLearning", () => store);
const demo = vi.hoisted(() => ({
  replayWorkflow: vi.fn(),
  recordingStatus: vi.fn(),
  takeRecording: vi.fn(),
  compileDemonstration: vi.fn(() => ({ ok: true, steps: ["Open Clock"], problems: [] })),
}));
vi.mock("../brain/memory/demonstration", () => demo);
import { PlaybookDetails, RecordDemonstration } from "./TeachByShowing";
import { setAtlasEnabled } from "../brain/memory/atlas";

const text = (view) => JSON.stringify(view.toJSON());
const card = (over = {}) => ({
  id: "wf_1",
  name: "Gym alarm",
  triggers: ["gym time"],
  status: "candidate",
  verified: 1,
  lines: ["Open Clock", "Tap “Add alarm”", "Type into “Label”: your alarm label"],
  parameters: [{ name: "alarm_label", type: "text", required: true }],
  ...over,
});
const button = (view, label) =>
  view.root.findAll((n) => n.type === "button" && JSON.stringify(n.children).includes(label))[0];

it("says what's left before a playbook can run, and how to run it after", async () => {
  let view;
  await act(async () => {
    view = create(<PlaybookDetails playbook={card()} />);
  });
  expect(text(view)).toContain("1/3 verified test runs. 2 more");
  expect(text(view)).toContain("“run Gym alarm” or “gym time”");
  expect(text(view)).toContain("Test run (1/3)");
  // Steps stay folded until asked for.
  expect(text(view)).not.toContain("Add alarm");
  await act(async () => button(view, "Show 3 steps").props.onClick());
  expect(text(view)).toContain("your alarm label");

  await act(async () => view.update(<PlaybookDetails playbook={card({ status: "promoted" })} />));
  expect(text(view)).toContain("Ready. Say “run Gym alarm”");
});

it("opens the steps and the first test run right after saving", async () => {
  let view;
  await act(async () => {
    view = create(<PlaybookDetails playbook={card({ verified: 0 })} justSaved />);
  });
  expect(text(view)).toContain("Add alarm");
  // The test run is already open: its parameter field is showing.
  expect(view.root.findByProps({ "aria-label": "alarm label" }).props.placeholder).toBe(
    "alarm label for this run",
  );
});

it("renames from the card and offers a disabled one another test", async () => {
  const onChanged = vi.fn();
  let view;
  await act(async () => {
    view = create(
      <PlaybookDetails playbook={card({ status: "disabled" })} onChanged={onChanged} />,
    );
  });
  expect(text(view)).not.toContain("Test run");
  await act(async () => button(view, "Test again").props.onClick());
  expect(store.retestWorkflow).toHaveBeenCalledWith("wf_1");

  await act(async () => button(view, "Rename").props.onClick());
  await act(async () =>
    view.root
      .findByProps({ "aria-label": "Name" })
      .props.onChange({ target: { value: "Leg day" } }),
  );
  await act(async () =>
    view.root
      .findByProps({ "aria-label": "Trigger phrases" })
      .props.onChange({ target: { value: "leg day, legs ," } }),
  );
  await act(async () => button(view, "Save").props.onClick());
  expect(store.updatePlaybookDetails).toHaveBeenCalledWith("wf_1", "Leg day", ["leg day", "legs"]);
  expect(onChanged).toHaveBeenCalledTimes(2);
});

it("shows a learned skill's request and match score, and turns it on only from your tap", async () => {
  setAtlasEnabled(true);
  const onChanged = vi.fn();
  const learned = card({
    name: "send … to …",
    template: "send {message} to {contact}",
    brink: "Send",
    atlas: { ready: false, why: "", promotable: false, matches: 2, observed: 3, heals: 0 },
  });
  let view;
  await act(async () => {
    view = create(<PlaybookDetails playbook={learned} onChanged={onChanged} />);
  });
  expect(text(view)).toContain("Learning “send … to …”, asking you before it presses “Send”");
  expect(text(view)).toContain("Matched what you did 2 of 3 times");
  expect(button(view, "Turn on")).toBeUndefined();

  const good = { ...learned, atlas: { ...learned.atlas, promotable: true, matches: 3 } };
  await act(async () => view.update(<PlaybookDetails playbook={good} onChanged={onChanged} />));
  await act(async () => button(view, "Turn on").props.onClick());
  expect(store.approveFromShadow).toHaveBeenCalledWith("wf_1");
  expect(onChanged).toHaveBeenCalled();
  await act(async () =>
    view.update(
      <PlaybookDetails playbook={{ ...good, status: "promoted" }} onChanged={onChanged} />,
    ),
  );
  expect(text(view)).toContain("Ready. Say something like “send … to …”");

  // App Atlas off: no Turn on, and nothing on the card says it is on or could be.
  setAtlasEnabled(false);
  await act(async () =>
    view.update(<PlaybookDetails playbook={{ ...good }} onChanged={onChanged} />),
  );
  for (const status of ["candidate", "promoted"]) {
    await act(async () =>
      view.update(<PlaybookDetails playbook={{ ...good, status }} onChanged={onChanged} />),
    );
    expect(button(view, "Turn on")).toBeUndefined();
    expect(text(view)).toContain("App Atlas is off");
    expect(text(view)).not.toMatch(/is on\.|turn it on now|Ready\./);
  }
});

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

it("still says why a run failed once that run has switched the playbook off", async () => {
  const why =
    "Step 2 (Tap “Search”) didn't have the expected result. “Gym alarm” is off until you record it again.";
  demo.replayWorkflow.mockResolvedValueOnce({ ok: false, summary: why });
  let view;
  const ready = { status: "promoted", parameters: [] };
  const off = () =>
    view.update(<PlaybookDetails playbook={card({ status: "disabled" })} onChanged={off} />);
  await act(async () => {
    view = create(<PlaybookDetails playbook={card(ready)} justSaved onChanged={() => off()} />);
  });
  await act(async () => button(view, "Run").props.onClick());
  expect(text(view)).toContain("Test again");
  expect(text(view)).toContain(why);
});
