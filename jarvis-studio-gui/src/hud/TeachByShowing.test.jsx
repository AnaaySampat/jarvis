import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  updatePlaybookDetails: vi.fn(() => ({ ok: true, summary: "Saved." })),
  retestWorkflow: vi.fn(() => ({ ok: true, summary: "back to learning" })),
  approveFromShadow: vi.fn(() => ({ ok: true, summary: "“send … to …” is on." })),
}));
vi.mock("../brain/memory/proceduralLearning", () => store);
vi.mock("../brain/memory/demonstration", () => ({ replayWorkflow: vi.fn() }));
import { PlaybookDetails } from "./TeachByShowing";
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
