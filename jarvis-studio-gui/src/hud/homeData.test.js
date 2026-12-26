import { expect, it, vi } from "vitest";
import { lowBattery, readinessRows, runRoutine, wakeActive } from "./homeData";

it("a routine run from home is sent as that routine's turn, not the user's words", async () => {
  const runAction = vi.fn(async () => ({ ok: true, summary: "Turn on the lamp. Play jazz." }));
  const onSend = vi.fn();
  await runRoutine(runAction, onSend, "movie night");
  expect(runAction).toHaveBeenCalledWith({ type: "routine", do: "run", name: "movie night" });
  expect(onSend).toHaveBeenCalledWith(
    "Turn on the lamp. Play jazz.",
    "Run movie night",
    undefined,
    false,
    { routine: "movie night" },
  );
});

it("a routine that didn't load sends nothing", async () => {
  const onSend = vi.fn();
  await runRoutine(async () => ({ ok: false, summary: "No such routine." }), onSend, "x");
  expect(onSend).not.toHaveBeenCalled();
});

const rows = (sysInfo, extra = {}) =>
  Object.fromEntries(
    readinessRows({ sysInfo, onOpenSettings: vi.fn(), ...extra }).map((r) => [r.label, r]),
  );

it("says when there's no AI provider, and only once the keys have been read", () => {
  expect(rows({ needs_setup: true }).Model).toMatchObject({
    value: "No AI provider",
    tone: "warn",
  });
  const open = vi.fn();
  rows({ needs_setup: true }, { onOpenSettings: open }).Model.onClick();
  expect(open).toHaveBeenCalledWith("keys");
  // Keys not read yet: no false alarm.
  expect(rows({ needs_setup: undefined }).Model.tone).toBe("on");
});

it("says offline instead of a model count that can't answer", () => {
  const sys = { needs_setup: false, routing: { models: [1, 2, 3] } };
  expect(rows(sys).Model).toMatchObject({ value: "Auto · 3 models", tone: "on" });
  const net = vi.fn();
  const off = rows(sys, { offline: true, onOpenNetwork: net }).Model;
  expect(off).toMatchObject({ value: "Offline", tone: "warn", go: "Wi-Fi" });
  expect(off.need).toMatch(/offline/);
  off.onClick();
  expect(net).toHaveBeenCalled();
});

it("only claims 'Hey Jarvis' when a key can transcribe it", () => {
  expect(wakeActive({ wake_word: true })).toBe(false);
  expect(wakeActive({ wake_word: true, has_groq_key: true })).toBe(true);
  expect(wakeActive({ has_vertex_sa: true })).toBe(true);
  expect(wakeActive({ wake_word: false, has_groq_key: true })).toBe(false);
  expect(rows({ has_gemini_key: true }).Voice.value).toBe("Mic button only");
  expect(rows({ has_groq_key: true }).Voice.value).toBe("Wake word on");
  expect(rows({ has_groq_key: true, wake_word: false }).Voice.value).toBe("Mic button only");
});

it("calls the battery low only when it's known, under 20% and not charging", () => {
  expect(lowBattery({ batteryPct: 19, charging: false })).toBe(true);
  expect(lowBattery({ batteryPct: 19, charging: true })).toBe(false);
  expect(lowBattery({ batteryPct: 20, charging: false })).toBe(false);
  expect(lowBattery({ batteryPct: null, charging: false })).toBe(false);
  expect(lowBattery(undefined)).toBe(false);
});

it("says when JARVIS can't answer at all, and what each fix is for", () => {
  expect(rows({ needs_setup: false }).Model.problem).toBeUndefined();
  expect(rows({ needs_setup: false }, { offline: true }).Model.problem).toBe("offline");
  // No key is the one to fix first: with Wi-Fi back it still couldn't answer.
  expect(rows({ needs_setup: true }, { offline: true }).Model.problem).toBe("nokey");
  expect(rows({}, { appControlOn: false })["App control"].why).toMatch(/tap and type/);
});
