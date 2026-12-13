import { expect, it, vi } from "vitest";
import { runSelfTest } from "./selfTest";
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
