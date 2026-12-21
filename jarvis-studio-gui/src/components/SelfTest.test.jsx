import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { IntentLogGroup, SelfTestGroup } from "./SelfTest";

const native = vi.hoisted(() => ({
  selfTestNightly: vi.fn(),
  lessonsNightly: vi.fn(),
  artifactAction: vi.fn(),
}));
vi.mock("../brain/platform", () => ({ ...native, readEcosystemHealth: vi.fn() }));

/** A night as SelfTestNight.kt keeps it (the core's `setup.overnight_test` file). */
const nightFile = (night, counts = { passed: 9, failed: 0, skipped: 6 }) => ({
  build_id: "JARVIS 3.1.0 (Android API 36)",
  runs: [],
  checks: {},
  stops: [],
  devices: [],
  battery: [],
  self_test: {
    kind: "self_test",
    trigger: "overnight",
    night,
    at: `${night}T02:10:00.000Z`,
    ...counts,
    note: "",
    results: [
      {
        id: "volume",
        title: "Media volume",
        status: "passed",
        detail: "Set step 6 and read it back, then put it back to 7.",
        ms: 40,
      },
      {
        id: "torch",
        title: "Torch",
        status: "skipped",
        detail: "Not run at night: the torch would light up the room.",
        ms: 0,
      },
    ],
  },
});

// Mid-morning after the night of 16 Dec, local time.
const morning = () => new Date(2026, 11, 16, 9, 30);
const text = (node) => node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");

async function render() {
  let view;
  await act(async () => {
    view = create(<SelfTestGroup onRun={vi.fn()} sysInfo={{}} pcState="" now={morning} />);
  });
  return view;
}
const status = (view) =>
  view.root
    .findAll((n) => n.props.role === "status")
    .map(text)
    .join(" | ");
const toggle = (view) => view.root.find((n) => n.type === "input" && n.props.role === "switch");
const button = (view, label) => view.root.find((n) => n.type === "button" && text(n) === label);

beforeEach(() => {
  native.selfTestNightly.mockReset();
  native.lessonsNightly.mockReset().mockResolvedValue(null);
  native.artifactAction.mockReset();
});

it("shows no overnight switch off the phone", async () => {
  native.selfTestNightly.mockResolvedValue(null);
  const view = await render();
  expect(view.root.findAll((n) => n.props.role === "switch")).toHaveLength(0);
  expect(native.selfTestNightly).toHaveBeenCalledWith("get");
});

it("is off until switched on, and the phone's answer is what shows", async () => {
  native.selfTestNightly.mockResolvedValueOnce({ enabled: false, nights: [] });
  const view = await render();
  expect(toggle(view).props.checked).toBe(false);
  expect(status(view)).toBe("");
  native.selfTestNightly.mockResolvedValueOnce({ enabled: true, nights: [] });
  await act(async () => toggle(view).props.onChange({ target: { checked: true } }));
  expect(native.selfTestNightly).toHaveBeenLastCalledWith("on");
  expect(toggle(view).props.checked).toBe(true);
  // A phone that didn't answer leaves the switch where the phone last said it was.
  native.selfTestNightly.mockResolvedValueOnce(null);
  await act(async () => toggle(view).props.onChange({ target: { checked: false } }));
  expect(native.selfTestNightly).toHaveBeenLastCalledWith("off");
  expect(toggle(view).props.checked).toBe(true);
});

it("shows last night's counts beside the button and shares that night's file", async () => {
  const last = nightFile("2026-12-16");
  native.selfTestNightly.mockResolvedValue({
    enabled: true,
    nights: [last, nightFile("2026-12-15")],
  });
  const view = await render();
  expect(status(view)).toBe("Last night: 9 passed, 6 skipped.");
  expect(text(view.root.findByProps({ className: "sp-selftest-passed" }))).toContain(
    "Media volume",
  );
  await act(async () => button(view, "Share that night").props.onClick());
  expect(native.artifactAction).toHaveBeenCalledWith(
    "share",
    "jarvis-self-test-2026-12-16.json",
    JSON.stringify(last, null, 2),
  );
});

it("names an older night by its date, and counts a failure", async () => {
  native.selfTestNightly.mockResolvedValue({
    enabled: true,
    nights: [nightFile("2026-12-14", { passed: 8, failed: 1, skipped: 6 }), { not: "a night" }],
  });
  const view = await render();
  expect(status(view)).toMatch(/^Night of .*14.*: 8 passed, 1 failed, 6 skipped\.$/);
});

/** The card's own rows: the first host element under each child of `.sp-well`. */
function wellRows(view) {
  const well = view.root.find((n) => n.props.className === "sp-well");
  const rows = (node) =>
    node.children.flatMap((c) =>
      typeof c === "string" ? [c] : typeof c.type === "string" ? [c] : rows(c),
    );
  return rows(well);
}
const padded = (row) =>
  typeof row !== "string" &&
  String(row.props.className ?? "")
    .split(" ")
    .includes("sp-field");

it("keeps every row inside the card's padding (device run 2026-12-17)", async () => {
  native.selfTestNightly.mockResolvedValue({ enabled: false, nights: [] });
  const file = nightFile("2026-12-16");
  let view;
  await act(async () => {
    view = create(
      <SelfTestGroup
        onRun={vi.fn(async () => file)}
        sysInfo={{}}
        pcState=""
        now={morning}
        onPhone
      />,
    );
  });
  await act(async () => button(view, "Run self-test").props.onClick());
  expect(text(view.root.findByProps({ className: "sp-selftest-passed" }))).toContain(
    "Media volume",
  );
  expect(wellRows(view).filter((r) => !padded(r))).toEqual([]);
  let log;
  await act(async () => {
    log = create(<IntentLogGroup />);
  });
  expect(wellRows(log).filter((r) => !padded(r))).toEqual([]);
});

it("has a switch for learning from failed tasks, off until it's turned on", async () => {
  native.selfTestNightly.mockResolvedValue(null);
  native.lessonsNightly.mockResolvedValue({ enabled: false, proposed: [] });
  const view = await render();
  expect(toggle(view).props.checked).toBe(false);
  expect(text(view.root)).toContain("Learn from failed tasks overnight");
  expect(text(view.root)).toContain("Never what you asked");
  native.lessonsNightly.mockResolvedValue({ enabled: true, proposed: [] });
  await act(async () => toggle(view).props.onChange({ target: { checked: true } }));
  // On, and handed the failures there are, for tonight.
  expect(native.lessonsNightly.mock.calls.map(([action]) => action)).toEqual(["get", "on", "sync"]);
  expect(toggle(view).props.checked).toBe(true);
  // A switch the phone didn't answer for stays where it was.
  native.lessonsNightly.mockResolvedValue(null);
  await act(async () => toggle(view).props.onChange({ target: { checked: false } }));
  expect(toggle(view).props.checked).toBe(true);
});
