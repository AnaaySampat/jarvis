import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  nextAct,
  petEnabled,
  petIdentity,
  petMood,
  petReact,
  petSeed,
  petSignals,
  replyOutcome,
  setPetEnabled,
  subscribePet,
} from "./pet";

const values = new Map<string, string>();
beforeEach(() => {
  values.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, String(v)),
    removeItem: (k: string) => values.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("Blip", () => {
  it("keeps one seed per install, so the same Blip comes back", () => {
    const seed = petSeed();
    expect(petSeed()).toBe(seed);
    expect(JSON.parse(values.get("jarvis.pet.v1")!).seed).toBe(seed);
    const day = new Date(2026, 5, 1);
    expect(petIdentity(seed, day)).toEqual(petIdentity(seed, day));
    expect(petIdentity(seed, new Date(2026, 11, 25)).accessory).toBe("santa");
  });

  it("is on until switched off, and says so to subscribers", () => {
    expect(petEnabled()).toBe(true);
    const heard = vi.fn();
    const stop = subscribePet(heard);
    setPetEnabled(false);
    expect(petEnabled()).toBe(false);
    expect(heard).toHaveBeenCalledOnce();
    stop();
    setPetEnabled(true);
    expect(heard).toHaveBeenCalledOnce();
  });

  it("celebrates only what a reply's own results report", () => {
    expect(replyOutcome({ toolActivity: [{ state: "completed" }] })).toBe("succeeded");
    expect(replyOutcome({ toolActivity: [{ state: "completed" }, { state: "failed" }] })).toBe(
      "failed",
    );
    expect(replyOutcome({ toolActivity: [{ state: "unconfirmed" }] })).toBe("unsure");
    expect(replyOutcome({ actions: [{ type: "generate_image", ok: false }] })).toBe("failed");
    // A card that says nothing about success, or a plain answer: no cheer.
    expect(replyOutcome({ actions: [{ type: "artifact" }] })).toBe("none");
    expect(replyOutcome({})).toBe("none");
  });

  it("reads the mood from what's happening", () => {
    expect(petMood({ status: "thinking" })).toBe("thinking");
    expect(petMood({ status: "idle", online: false })).toBe("worried");
    expect(petMood({ outcome: "succeeded", outcomeAgeMs: 100 })).toBe("proud");
    expect(petMood({ idleMs: NaN })).toBe("idle");
  });

  it("acts and reacts through the core", () => {
    const step = nextAct("zippy", "idle", 123);
    expect(step.delayMs).toBeGreaterThanOrEqual(2500);
    expect(step.rng).not.toBe(123);
    expect(nextAct("zippy", "speaking", 1).act).toBeNull();
    expect(petReact("hold", "curious", "idle", 0).act).toBe("pet");
    expect(petReact("tap", "curious", "idle", 6).act).toBe("dizzy");
  });
});

describe("Blip's status light and privacy indicator", () => {
  it("shows an all-clear when nothing needs the user", () => {
    const s = petSignals({ status: "idle", appControl: true, pc: "idle" });
    expect(s.badge).toBeNull();
    expect(s.mic).toBe("off");
    expect(s.lines).toEqual([
      { tone: "ok", text: "Nothing needs you right now.", action: null, go: null },
    ]);
  });

  it("carries the banner's fixes and says which sensors are on", () => {
    const s = petSignals({
      status: "listening",
      appControl: false,
      camera: true,
      modelsRestMs: 30_000,
      pc: "online",
    });
    expect(s.badge).toBe("fix");
    expect(s.mic).toBe("live");
    expect(s.camera).toBe(true);
    expect(s.pcLinked).toBe(true);
    expect(s.lines.map((l) => l.action)).toEqual(["app_control", "models", null, "gestures"]);
    expect(s.lines[1]!.text).toContain("under a minute");
  });

  it("ignores a resting time that isn't a number", () => {
    expect(petSignals({ modelsRestMs: Number.NaN }).badge).toBeNull();
  });
});
