import { describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  health: null as unknown,
  home: { ok: true, summary: "", homes: 0, here: false } as unknown,
}));
vi.mock("./platform", () => ({
  readEcosystemHealth: vi.fn(async () => native.health),
  homeNetwork: vi.fn(async () => native.home),
  intentsSync: vi.fn(async () => null),
  pollIntentFires: vi.fn(async () => null),
  scheduleRoutineAlarms: vi.fn(async () => null),
  syncArrivals: vi.fn(async () => null),
}));

import { checkSetup, setupFacts } from "./setupCheck";
import type { NativeHealth } from "./platform";

const healthy: NativeHealth = {
  ok: true,
  appVersion: "3.1.0",
  sdk: 34,
  permissions: {
    accessibility: true,
    microphone: true,
    calendar: true,
    notificationAccess: true,
    notifications: true,
  },
  batteryExempt: true,
  backgroundRestricted: false,
  wakeListening: true,
  portableBackground: false,
};
const sysInfo = { needs_setup: false, wake_word: true, wa_mode: "off", calendar_sync: true };

describe("Check my setup", () => {
  it("reads the native report, the settings and what's waiting into facts", () => {
    const facts = setupFacts(
      { sysInfo: { ...sysInfo, wa_mode: "always" }, pcState: "idle", online: true },
      { ...healthy, permissions: { ...healthy.permissions, notificationAccess: false } },
      { ok: true, summary: "", homes: 0, here: false },
      [{ name: "welcome", prompt: "x", days: "daily", trigger: "home" }],
      [],
    );
    expect(facts).toMatchObject({
      native: true,
      keys: true,
      whatsapp: true,
      notificationAccess: false,
      homeWaiting: 1,
      homes: 0,
      notifying: 1,
    });
    // Off-device: nothing read is called fine.
    const blind = setupFacts({ sysInfo, pcState: "", online: true }, null, null, [], []);
    expect(blind).toMatchObject({ native: false, accessibility: null, batteryExempt: null });
  });

  it("lists what needs the user first, each with its fix", async () => {
    native.health = { ...healthy, permissions: { ...healthy.permissions, accessibility: false } };
    const report = await checkSetup({
      sysInfo: { ...sysInfo, needs_setup: true },
      pcState: "unauthorized",
      online: false,
    });
    expect(report.summary).toBe("4 things need you.");
    expect(report.items.slice(0, 4).map((i) => [i.id, i.fix?.action])).toEqual([
      ["keys", "keys"],
      ["network", "wifi"],
      ["accessibility", "accessibility"],
      ["pc", "pair"],
    ]);
  });

  it("says when everything checks out", async () => {
    native.health = healthy;
    const report = await checkSetup({ sysInfo, pcState: "online", online: true });
    expect(report).toMatchObject({ fixes: 0, summary: "Everything checks out." });
  });
});
