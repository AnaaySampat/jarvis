import { expect, it, vi } from "vitest";
import { coreCall } from "./core";
import { nightlySelfTest, runSelfTest, type SelfTestFile } from "./selfTest";
import { evaluateFoundationGate } from "../../../scripts/foundation-gate.mjs";

const mem = new Map<string, string>();
const storage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const health = {
  ok: true,
  appVersion: "1.4.0",
  sdk: 34,
  permissions: { accessibility: true, microphone: true },
  batteryExempt: true,
  backgroundRestricted: false,
  wakeListening: true,
  portableBackground: true,
};

it("runs ten read-only checks and writes a file the gate never counts", async () => {
  const executeAction = vi.fn(async () => ({ ok: true, summary: "It's 9:41 AM." }));
  const file = await runSelfTest({
    sysInfo: { needs_setup: false },
    pcState: "",
    executeAction,
    readHealth: async () => health,
    storage,
    now: () => Date.UTC(2026, 11, 13, 9),
  });
  // The one dispatch asks for the time: the chokepoint runs and nothing changes.
  expect(executeAction).toHaveBeenCalledExactlyOnceWith({ type: "time" });
  expect(mem.size).toBe(0); // the storage probe cleans up after itself
  expect(file.build_id).toBe("JARVIS 1.4.0 (Android API 34)");
  expect(file.self_test.at).toBe("2026-12-13T09:00:00.000Z");
  expect(file.self_test.trigger).toBe("button");
  expect(file.self_test.results).toHaveLength(10);
  expect(file.self_test).toMatchObject({ passed: 9, failed: 0, skipped: 1 });
  expect(file.self_test.results.find((c) => c.id === "pc_link")?.status).toBe("skipped");
  const gate = evaluateFoundationGate(file);
  expect(gate.passed).toBe(false);
  expect(gate.live_runs).toBe(0);
});

it("never passes what it couldn't see, and only the result's own word counts", async () => {
  const file = await runSelfTest({
    sysInfo: {},
    pcState: "offline",
    executeAction: async () => {
      throw new Error("no route");
    },
    readHealth: async () => {
      throw new Error("bridge down");
    },
    storage,
  });
  const status = (id: string) => file.self_test.results.find((c) => c.id === id)?.status;
  expect(file.build_id).toBe("browser preview");
  expect(status("bridge")).toBe("failed");
  expect(status("app_control")).toBe("skipped");
  expect(status("dispatch")).toBe("failed");
  expect(file.self_test.results.find((c) => c.id === "dispatch")?.detail).toBe(
    "get_time failed: no route",
  );
  expect(status("pc_link")).toBe("failed");
  expect(status("keys")).toBe("failed");
});

// ── The overnight run (SelfTestNight.kt asks the same core over JNI) ──

/** What the native runner sends: snake_case, as the button's probes. */
const nightProbes = {
  core_answers: ["dumb", "very-smart"],
  storage: true,
  readers: [
    {
      plan: {
        version: 2,
        strategy: "plan-runner",
        source: "routine",
        steps: [{ kind: "device", action: "dnd_on", says: "turn Do Not Disturb on" }],
      },
      expect_ok: true,
      kotlin: { ok: true, reason: "", steps: 1 },
    },
  ],
  accessibility: true,
  microphone: true,
  battery_exempt: true,
  background_restricted: false,
  wake_word_on: true,
  wake_listening: true,
  routes: 2,
  usable_routes: 2,
  volume: { before: 7, target: 6, set_ok: true, read: 6, after: 7 },
  volume_skip: "",
  interrupted: false,
  restore: "",
  ms: {},
};

type Night = { file: SelfTestFile; notice: { title: string; text: string } | null };
const night = (probes: object) =>
  coreCall(
    "setup.overnight_test",
    probes,
    "JARVIS 3.1.0 (Android API 36)",
    "2026-12-16T02:10:00.000Z",
    "2026-12-16",
  ) as Night;

it("writes the overnight night in the button's shape, which the gate never counts", async () => {
  const { file, notice } = night(nightProbes);
  const button = await runSelfTest({
    sysInfo: {},
    pcState: "",
    readHealth: async () => null,
    storage,
  });
  expect(Object.keys(file)).toEqual(Object.keys(button));
  expect(file.self_test).toMatchObject({
    kind: "self_test",
    trigger: "overnight",
    night: "2026-12-16",
    passed: 9,
    failed: 0,
    skipped: 6,
  });
  expect(notice).toBeNull();
  const gate = evaluateFoundationGate(file);
  expect(gate.passed).toBe(false);
  expect(gate.live_runs).toBe(0);
  // Nothing it couldn't see passes, and a failure leaves the morning notice.
  const blind = night({});
  expect(blind.file.self_test.results.every((c) => c.status !== "passed")).toBe(true);
  expect(blind.notice?.title).toMatch(/^Overnight self-test: \d+ checks failed$/);
});

it("reads the overnight switch and keeps only real nights", async () => {
  const { file } = night(nightProbes);
  const read = vi.fn(async () => ({ enabled: true, nights: [file, { junk: true }, null] }));
  expect(await nightlySelfTest("get", read)).toEqual({ enabled: true, nights: [file] });
  expect(read).toHaveBeenCalledWith("get");
  expect(await nightlySelfTest("on", async () => null)).toBeNull();
  expect(
    await nightlySelfTest("off", async () => {
      throw new Error("bridge down");
    }),
  ).toBeNull();
});
