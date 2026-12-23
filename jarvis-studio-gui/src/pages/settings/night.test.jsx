/* Switches the phone keeps itself (the night test, learning from what failed, the alarm warning):
   they show what the phone answered, never what was pressed. */
import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { button, words } from "../readForTests";
import { counts, curly, nightWords, serversLine, voiceGroups } from "./wording";

const native = vi.hoisted(() => ({
  selfTestNightly: vi.fn(),
  lessonsNightly: vi.fn(),
  artifactAction: vi.fn(),
  alarmClashConfig: vi.fn(),
}));
vi.mock("../../components/Sheet", () => import("../sheetForTests"));
vi.mock("../../components/AppControlGuide", () => ({ default: () => null }));
vi.mock("../../brain/platform", () => ({
  ...native,
  readEcosystemHealth: vi.fn(),
  getGrantedFolder: () => null,
  pickGrantedFolder: vi.fn(),
  requestCalendarPermission: vi.fn(),
}));

const { default: SelfTestPage } = await import("./SelfTest");
const { default: AccessPage } = await import("./Access");

const result = (id, title, status, detail) => ({ id, title, status, detail, ms: 1 });
/** A night as SelfTestNight.kt keeps it (the core's `setup.overnight_test` file). */
const nightFile = (night) => ({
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
    note: "",
    passed: 1,
    failed: 0,
    skipped: 1,
    results: [
      result("volume", "Media volume", "passed", "Set step 6 and read it back."),
      result("torch", "Torch", "skipped", "Not run at night."),
    ],
  },
});
async function show(el) {
  let view;
  await act(async () => (view = create(el)));
  return view;
}
const press = (view, name) => act(async () => button(view, name).props.onClick());
const on = (view, name) => button(view, name).props["aria-checked"];

beforeEach(() => {
  native.selfTestNightly.mockReset();
  native.lessonsNightly.mockReset().mockResolvedValue({ enabled: false, proposed: [] });
  native.artifactAction.mockReset();
  native.alarmClashConfig.mockReset();
});

it("the night test is off until the phone says it is on, and stays when it doesn't answer", async () => {
  native.selfTestNightly.mockResolvedValueOnce({ enabled: false, nights: [] });
  const view = await show(<SelfTestPage open sysInfo={{}} />);
  expect(on(view, "Test myself at night")).toBe(false);
  native.selfTestNightly.mockResolvedValueOnce({ enabled: true, nights: [] });
  await press(view, "Test myself at night");
  expect(native.selfTestNightly).toHaveBeenLastCalledWith("on");
  expect(on(view, "Test myself at night")).toBe(true);
  native.selfTestNightly.mockResolvedValueOnce(null);
  await press(view, "Test myself at night");
  expect(native.selfTestNightly).toHaveBeenLastCalledWith("off");
  expect(on(view, "Test myself at night")).toBe(true);
  await act(async () => view.unmount());
});

it("learning from what failed hands over tonight's failures once it is on", async () => {
  native.selfTestNightly.mockResolvedValue(null);
  const view = await show(<SelfTestPage open sysInfo={{}} />);
  expect(words(view)).toContain("Your phone didn’t tell me about the night test");
  native.lessonsNightly.mockResolvedValue({ enabled: true, proposed: [] });
  await press(view, "Learn from what failed");
  expect(native.lessonsNightly.mock.calls.map(([action]) => action)).toEqual(["get", "on", "sync"]);
  expect(on(view, "Learn from what failed")).toBe(true);
  await act(async () => view.unmount());
});

it("shows the last night and shares that night's file, unchanged", async () => {
  const last = nightFile("2026-12-14");
  native.selfTestNightly.mockResolvedValue({ enabled: true, nights: [last] });
  const view = await show(<SelfTestPage open sysInfo={{}} />);
  expect(words(view)).toContain("1 passed, 1 skipped");
  expect(words(view)).toContain("Skipped. Not run at night.");
  await press(view, "Share that night");
  expect(native.artifactAction).toHaveBeenCalledWith(
    "share",
    "jarvis-self-test-2026-12-14.json",
    JSON.stringify(last, null, 2),
  );
  await act(async () => view.unmount());
});

it("a test run now says what failed, and nothing passed when it couldn't run", async () => {
  native.selfTestNightly.mockResolvedValue({ enabled: false, nights: [] });
  const file = {
    self_test: {
      passed: 0,
      failed: 1,
      skipped: 0,
      results: [result("core", "Decision core", "failed", "It didn't answer.")],
    },
  };
  const run = vi.fn().mockResolvedValueOnce(file).mockRejectedValueOnce(new Error("no link"));
  const view = await show(<SelfTestPage open sysInfo={{}} onSelfTest={run} />);
  await press(view, "Test me now");
  expect(words(view)).toContain("1 failed");
  expect(words(view)).not.toContain("Everything I ran passed");
  await press(view, "Test again");
  expect(words(view)).toContain("The test couldn’t run: no link");
  await act(async () => view.unmount());
});

it("the alarm warning shows what the phone answers", async () => {
  native.alarmClashConfig.mockResolvedValueOnce({ enabled: true });
  const props = { open: true, sysInfo: {}, onSave: vi.fn(), onSetLocation: vi.fn() };
  const view = await show(<AccessPage {...props} />);
  const name = "Warn me if my alarm is too late";
  expect(on(view, name)).toBe(true);
  native.alarmClashConfig.mockResolvedValueOnce({ enabled: false });
  await press(view, name);
  expect(native.alarmClashConfig).toHaveBeenLastCalledWith("off");
  expect(on(view, name)).toBe(false);
  native.alarmClashConfig.mockResolvedValueOnce(null);
  await press(view, name);
  expect(on(view, name)).toBe(false);
  await act(async () => view.unmount());

  native.alarmClashConfig.mockResolvedValue(null);
  const unread = await show(<AccessPage {...props} />);
  expect(button(unread, name)).toBeUndefined();
  expect(words(unread)).toContain("Your phone didn’t tell me whether the alarm warning is on");
  await act(async () => unread.unmount());
});

it("says nights, counts, servers and quotes the way they are read", () => {
  const morning = new Date(2026, 11, 16, 9, 30).getTime();
  expect(nightWords("2026-12-16", morning)).toBe("Last night");
  expect(nightWords("2026-12-15", morning)).toBe("The night before last");
  expect(nightWords("2026-12-10", morning)).toMatch(/^The night of .*10/);
  expect(nightWords(undefined, morning)).toBe("The last night");
  expect(counts({ passed: 0, failed: 0, skipped: 0 })).toBe("Nothing ran");
  expect(serversLine({ servers: [] })).toBe("None");
  expect(serversLine({ servers: [{ label: "Notes", enabled: false }] })).toBe("Notes, off");
  expect(serversLine({ servers: [{ enabled: true }, { enabled: false }] })).toBe("2, 1 on");
  expect(curly(`"Hey Jarvis" isn't on ("this")`)).toBe("“Hey Jarvis” isn’t on (“this”)");
});

it("lists the phone's own language first, and says which voices need the internet", () => {
  const groups = voiceGroups(
    [
      { name: "de", language: "de_DE" },
      { name: "us", language: "en-US" },
      { name: "gb", language: "en-GB", network: true },
    ],
    "en-GB",
  );
  expect(groups.map((g) => [g.code, g.near])).toEqual([
    ["en-GB", true],
    ["en-US", true],
    ["de-DE", false],
  ]);
  expect(groups[0].voices[0]).toMatchObject({ value: "gb", sub: "gb. Needs the internet." });
});
