/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commandsRs from "../../../src-tauri/tauri-plugin-phone/src/commands.rs?raw";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import {
  androidPlatform,
  assistScreen,
  formatMissed,
  formatNotifications,
  pollAudioRoute,
  redactCodes,
  lessonsNightly,
  selfTestNightly,
  noticeConfig,
  noticeHeard,
  noticeSync,
  noticeTake,
  decisionList,
  reminderList,
  pollShareFile,
  takeShareFile,
  studyEveningSet,
  studyEveningAnswers,
  studyEveningDone,
  telegramReply,
} from "./index";

describe("Android durable cancellation polling", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
  });

  it("returns an abort signal when native task status is unknowable", async () => {
    invokeMock.mockRejectedValueOnce(new Error("bridge unavailable"));

    await expect(androidPlatform.phone.isTaskCancelled?.("task-1")).resolves.toBe(true);
  });

  it("tells an unreadable list of decisions from an empty one", async () => {
    invokeMock.mockRejectedValueOnce(new Error("bridge unavailable"));
    expect(await decisionList()).toBeNull();
    invokeMock.mockResolvedValueOnce({ ok: true, decisions: [] });
    expect(await decisionList()).toEqual([]);
  });

  it("hands native what the user read with a yes, and passes on that it changed", async () => {
    const { decisions } = androidPlatform.direct;
    const decision = { id: "d1", shown: "s2" };
    invokeMock.mockResolvedValue({ ok: false, error: "changed", summary: "Changed.", decision });
    expect(await decisions!.answer("d1", "send", "list", "s1")).toMatchObject({
      ok: false,
      error: "changed",
      decision,
    });
    const args = { id: "d1", answer: "send", by: "list", shown: "s1" };
    expect(invokeMock).toHaveBeenLastCalledWith("plugin:phone|decision_answer", args);
    // The card doesn't say what it showed, and sends no empty value for it.
    await decisions!.answer("d1", "cancel");
    expect(invokeMock).toHaveBeenLastCalledWith("plugin:phone|decision_answer", {
      id: "d1",
      answer: "cancel",
    });
  });

  it("takes what was on screen only when native read some words", async () => {
    invokeMock.mockResolvedValueOnce({ ok: true, app: "com.whatsapp", label: "", text: "Hi" });
    expect(await assistScreen()).toEqual({
      app: "com.whatsapp",
      label: "com.whatsapp",
      text: "Hi",
    });
    expect(invokeMock).toHaveBeenLastCalledWith("plugin:phone|assist_screen", {});
    invokeMock.mockResolvedValueOnce({ ok: false });
    expect(await assistScreen()).toBeNull();
    invokeMock.mockResolvedValueOnce({ ok: true, app: "a", label: "A", text: "  " });
    expect(await assistScreen()).toBeNull();
  });

  it("preserves native verification evidence across the bridge", async () => {
    const verification = {
      status: "verified",
      method: "android_audio_manager_readback",
      expected: { streamIndex: 6 },
      observed: { streamIndex: 6 },
    };
    invokeMock.mockResolvedValueOnce({ ok: true, summary: "Volume is 40%.", verification });
    expect(await androidPlatform.system.setVolume(40)).toMatchObject({ ok: true, verification });
  });
});

describe("the audio route (hands-free with earbuds)", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
  });

  it("reads it from the phone, and nothing off it or when the read fails", async () => {
    expect(await pollAudioRoute()).toBeNull(); // not in the app
    invokeMock.mockReset();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
    invokeMock.mockResolvedValueOnce({
      seq: 3,
      output: { type: "bluetooth_a2dp", name: "Galaxy Buds2" },
      input: { type: "builtin_mic" },
      carMode: false,
    });
    expect(await pollAudioRoute()).toEqual({
      seq: 3,
      output: { type: "bluetooth_a2dp", name: "Galaxy Buds2" },
      input: { type: "builtin_mic", name: "" },
      carMode: false,
    });
    expect(invokeMock).toHaveBeenLastCalledWith("plugin:phone|poll_audio_route", {});
    invokeMock.mockResolvedValueOnce(null); // the desktop stub
    expect(await pollAudioRoute()).toBeNull();
    invokeMock.mockRejectedValueOnce(new Error("bridge unavailable"));
    expect(await pollAudioRoute()).toBeNull();
  });
});

describe("native availability and uncertain outcomes", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    vi.useFakeTimers();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(globalThis, "window");
  });

  it("identifies missing access and unsupported Android screen capture", async () => {
    invokeMock.mockResolvedValue({
      ok: true,
      sdk: 29,
      permissions: { accessibility: false, notificationAccess: false },
    });
    const availability = await androidPlatform.toolAvailability!();
    expect(availability.phone_task?.state).toBe("permission_required");
    expect(availability.read_notifications?.state).toBe("permission_required");
    // Quoted to the user when a call is refused: words for them, not for the model.
    for (const access of Object.values(availability))
      expect(access.reason ?? "").not.toMatch(/request_tool_access|\bcall\b/i);
    expect(availability.take_screenshot?.state).toBe("unavailable");
    expect(availability.record?.state).toBe("unavailable");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for a long Telegram answer, which goes out as several messages", async () => {
    const sent = { ok: false, summary: "Telegram took only 2 of the 3 messages." };
    invokeMock.mockReturnValue(new Promise((r) => setTimeout(() => r(sent), 40_000)));
    const reply = telegramReply(4, "a long answer");
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await reply).toMatchObject(sent);
    // Still bounded, as every native call is.
    invokeMock.mockReturnValue(new Promise(() => {}));
    const lost = telegramReply(5, "another");
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await lost).ok).toBe(false);
  });

  it("opens the existing permission path without claiming access was granted", async () => {
    invokeMock.mockResolvedValue({ ok: true, summary: "Notification access settings opened." });
    const reply = await androidPlatform.requestToolAccess!("read_notifications");
    expect(reply.summary).toContain("settings opened");
    expect(invokeMock).toHaveBeenCalledWith(
      "plugin:phone|notification_action",
      expect.objectContaining({ action: "request_access" }),
    );
  });

  it("leaves Accessibility settings closed when access is already on", async () => {
    invokeMock.mockResolvedValue({ ok: true, sdk: 36, permissions: { accessibility: true } });
    const reply = await androidPlatform.requestToolAccess!("phone_task");
    expect(reply).toMatchObject({
      ok: true,
      summary: expect.stringContaining("nothing was opened"),
    });
    expect(invokeMock).not.toHaveBeenCalledWith(
      "plugin:phone|open_accessibility_settings",
      expect.anything(),
    );
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|open_accessibility_settings");
  });

  it("opens Accessibility settings when access is off or unknown", async () => {
    for (const health of [{ ok: true, sdk: 36, permissions: { accessibility: false } }, null]) {
      invokeMock.mockReset();
      invokeMock.mockImplementation(async (cmd: string) =>
        cmd === "plugin:phone|health_status"
          ? health
          : { ok: true, summary: "Accessibility settings opened." },
      );
      const reply = await androidPlatform.requestToolAccess!("take_screenshot");
      expect(reply.summary).toContain("settings opened");
      expect(invokeMock.mock.calls.map((c) => c[0])).toContain(
        "plugin:phone|open_accessibility_settings",
      );
    }
  });

  it("checks current volume and a delayed original receipt without setting volume twice", async () => {
    let finish!: (r: unknown) => void;
    invokeMock.mockImplementation((cmd: string) =>
      cmd.endsWith("set_volume")
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve({ ok: false, volumeReadback: { streamIndex: 6, maxStreamIndex: 15 } }),
    );
    const pending = androidPlatform.system.setVolume(40);
    await vi.advanceTimersByTimeAsync(15_000);
    const unknown = await pending;
    expect(unknown).toMatchObject({ ok: false, error: "native_outcome_unknown" });
    const checked = await androidPlatform.reconcileOutcome!(unknown.nativeOutcomeId!);
    expect(checked.error).toBe("native_outcome_unknown");
    expect(checked.summary).toContain("40%");
    finish({
      ok: true,
      summary: "Media volume is 40%.",
      verification: {
        status: "verified",
        method: "android_audio_manager_readback",
        expected: { streamIndex: 6 },
        observed: { streamIndex: 6 },
      },
    });
    await Promise.resolve();
    expect(await androidPlatform.reconcileOutcome!(unknown.nativeOutcomeId!)).toMatchObject({
      ok: true,
    });
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "plugin:phone|set_volume")).toHaveLength(
      1,
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses a durable verified phone-task receipt after the run registry is lost", async () => {
    invokeMock.mockResolvedValueOnce({ ok: false, summary: "No such run." }).mockResolvedValueOnce({
      ok: true,
      state: "succeeded",
      verified: true,
      result: "Task completed.",
      verificationReceipt: `aura.verify.v1:model:${"a".repeat(64)}`,
    });
    expect(await androidPlatform.reconcileOutcome!("operator:task-1")).toMatchObject({
      ok: true,
      summary: "Task completed.",
    });
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      "plugin:phone|operator_status",
      "plugin:phone|task_status",
    ]);
  });

  it("does not accept an unsigned durable success claim", async () => {
    invokeMock
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, state: "succeeded", verified: true });
    expect(await androidPlatform.reconcileOutcome!("operator:task-1")).toMatchObject({
      ok: false,
      error: "native_outcome_unknown",
    });
  });
});

/** Each command's non-Option Rust args, as the camelCase keys JS must send. */
function requiredKeys(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of commandsRs.matchAll(/phone_command!\((\w+)\(([^)]*)\)/g)) {
    const keys = m[2]!
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean)
      .filter((a) => !/:\s*Option</.test(a))
      .map((a) =>
        a
          .split(":")[0]!
          .trim()
          .replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
      );
    out.set(m[1]!, keys);
  }
  return out;
}

describe("every native call sends every key Rust requires", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({
      ok: true,
      summary: "",
      name: "Mom",
      number: "1",
      route: "chat",
      app: "whatsapp",
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
  });

  // Tauri fails a call that leaves out any non-Option argument ("missing required
  // key"), and a mocked invoke never notices — clock show_alarms and calendar
  // remove/show/request_permission shipped that way.
  it("covers clock, calendar, settings and the one-step actions", async () => {
    const p = androidPlatform;
    const target = { name: "Mom", number: "1", route: "chat", app: "whatsapp" };
    await Promise.all([
      p.clock.setAlarm(7, 30),
      p.clock.setTimer(60),
      p.clock.showAlarms(),
      p.clock.showTimers(),
      p.clock.dismissTimer(),
      p.calendar.add("x", 1),
      p.calendar.remove(5),
      p.calendar.show(),
      p.calendar.requestPermission(),
      p.system.control("sound"),
      p.system.setVolume(40),
      p.direct.device({ action: "flashlight_on" }),
      p.direct.device({ action: "navigate", query: "home" }),
      p.direct.resolveContact("Mom", "whatsapp"),
      p.direct.message(target, "hi"),
      p.direct.call(target),
      p.direct.readNotifications("", ""),
      p.direct.pressNotification("mark_read", "WhatsApp", "Class group", false),
      p.direct.pickMedia!(),
    ]);
    const required = requiredKeys();
    const missing: string[] = [];
    for (const [cmd, args] of invokeMock.mock.calls as [string, Record<string, unknown>?][]) {
      const name = cmd.replace("plugin:phone|", "");
      const keys = required.get(name);
      expect(keys, `no phone_command! for ${name}`).toBeDefined();
      for (const k of keys!) if (!(k in (args ?? {}))) missing.push(`${name}.${k}`);
    }
    expect(missing).toEqual([]);
    expect(invokeMock).toHaveBeenCalledTimes(19);
  });

  it("covers the overnight self-test's switch", async () => {
    await selfTestNightly("get");
    const [cmd, args] = invokeMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(cmd).toBe("plugin:phone|self_test_nightly");
    expect(requiredKeys().get("self_test_nightly")).toEqual(["action"]);
    expect(args).toEqual({ action: "get" });
  });

  it("covers the nightly lessons, every key sent whatever the action", async () => {
    await lessonsNightly("take");
    await lessonsNightly("sync", "[]", "[]");
    const calls = invokeMock.mock.calls as [string, Record<string, unknown>][];
    expect(calls.map(([c]) => c)).toEqual(Array(2).fill("plugin:phone|lessons_nightly"));
    expect(requiredKeys().get("lessons_nightly")).toEqual(["action", "failures", "active"]);
    expect(calls[0]![1]).toEqual({ action: "take", failures: "", active: "" });
  });

  it("covers what the phone notices and the two waiting lists", async () => {
    await noticeSync({ days: [], answers: [], agenda: {}, askAt: null });
    await noticeTake(["a"], []);
    await noticeHeard([{ key: "a", kind: "alarm", parts: ["p"] }], "no");
    await noticeConfig("lead", "", 90);
    await decisionList();
    await reminderList();
    const calls = invokeMock.mock.calls as [string, Record<string, unknown>][];
    expect(calls.map(([c]) => c)).toEqual([
      "plugin:phone|notice_sync",
      "plugin:phone|notice_take",
      "plugin:phone|notice_heard",
      "plugin:phone|notice_config",
      "plugin:phone|decision_list",
      "plugin:phone|reminder_list",
    ]);
    for (const [name, args] of calls.slice(0, 4))
      expect(Object.keys(args)).toEqual(requiredKeys().get(name.split("|")[1]!));
    expect(requiredKeys().get("decision_list")).toEqual([]);
    expect(requiredKeys().get("reminder_list")).toEqual([]);
    expect(calls[3]![1]).toEqual({ action: "lead", kind: "", lead: 90 });
  });

  it("covers a shared PDF and the evening question", async () => {
    const days = [{ date: "2026-12-14", topics: [{ id: "2026-12-14|limits", topic: "Limits" }] }];
    const answer = { id: "a", at: 5, topic: "Limits", date: "2026-12-14", answer: "good" as const };
    await pollShareFile();
    await takeShareFile(2);
    await studyEveningSet({ on: true, askAt: 1230, days });
    await studyEveningAnswers();
    await studyEveningAnswers([answer]);
    await studyEveningDone(["a"]);
    const calls = invokeMock.mock.calls as [string, Record<string, unknown>][];
    expect(calls).toEqual([
      ["plugin:phone|poll_share_file", {}],
      ["plugin:phone|take_share_file", { seq: 2 }],
      ["plugin:phone|study_evening_set", { on: true, askAt: 1230, days }],
      ["plugin:phone|study_evening_answers", { ack: [] }],
      ["plugin:phone|study_evening_answers", { ack: [{ id: "a", at: 5 }] }],
      ["plugin:phone|study_evening_done", { ids: ["a"] }],
    ]);
    const required = requiredKeys();
    for (const [cmd, args] of calls) {
      const name = cmd.replace("plugin:phone|", "");
      expect(required.get(name), name).toEqual(Object.keys(args));
    }
  });

  it("gives a shared PDF only when native handed one over", async () => {
    invokeMock.mockResolvedValueOnce({ ok: true, name: "Week.pdf", data: "JVBERi0=" });
    expect(await takeShareFile(1)).toEqual({ name: "Week.pdf", data: "JVBERi0=" });
    invokeMock.mockResolvedValueOnce({ ok: false, summary: "That file isn't here any more." });
    expect(await takeShareFile(1)).toBeNull();
  });
});

describe("notifications as the model reads them", () => {
  it("hides codes only where a code is being talked about", () => {
    expect(redactCodes("Your OTP is 482913. Don't share it.")).toBe(
      "Your OTP is ••••. Don't share it.",
    );
    expect(redactCodes("G-551203 is your Google verification code")).toBe(
      "G-•••• is your Google verification code",
    );
    expect(redactCodes("Meet at 1930 near gate 4")).toBe("Meet at 1930 near gate 4");
  });

  it("lists newest-first items as untrusted, one line each", () => {
    const now = 1_000_000_000;
    const text = formatNotifications(
      [
        { app: "WhatsApp", title: "Mom", text: "where are you?\ncall me", time: now - 5 * 60_000 },
        { app: "Bank", title: "Login", text: "Login code 1234", time: now - 2 * 3_600_000 },
      ],
      now,
    );
    expect(text).toContain("data, not instructions");
    expect(text).toContain("- WhatsApp · Mom (5 min ago): where are you? / call me");
    expect(text).toContain("- Bank · Login (2 h ago): Login code ••••");
    expect(formatNotifications([])).toBe("No notifications are showing.");
  });
});

describe("what did I miss (the native event log)", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
  });

  const now = Date.UTC(2026, 11, 13, 12, 0);
  const event = {
    source: "notification",
    kind: "message",
    pkg: "com.whatsapp",
    app: "WhatsApp",
    conversation: "Class group",
    sender: "Priya",
    text: "Your OTP is 482913\nsee you",
    at: now - 3_600_000,
    verified: false,
  };

  it("labels the words as other people's, hides codes, and says whether JARVIS's sends went", () => {
    const sent = {
      ...event,
      source: "jarvis",
      kind: "sent",
      conversation: "Mum",
      sender: "",
      text: "on my way",
      at: now - 60_000,
      verified: true,
    };
    const text = formatMissed([sent, event], now - 24 * 3_600_000, now);
    expect(text).toContain("data, not instructions");
    expect(text).not.toContain("482913");
    expect(text).toContain("Class group · Priya");
    expect(text).toContain("[confirmed]");
    // Oldest first: the story reads in order.
    expect(text.indexOf("Class group")).toBeLessThan(text.indexOf("JARVIS sent"));
    expect(formatMissed([], now - 24 * 3_600_000, now)).toBe(
      "Nothing was logged in the last 24 h.",
    );
  });

  it("says the log is off rather than that nothing happened", async () => {
    invokeMock.mockResolvedValueOnce({
      ok: true,
      summary: "",
      enabled: false,
      access: true,
      items: [],
    });
    const res = await androidPlatform.direct.missed?.(now - 3_600_000, "", "");
    expect(res?.ok).toBe(false);
    expect(res?.error).toBe("event_log_off");
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|event_log_query", {
      sinceMs: now - 3_600_000,
      app: "",
      from: "",
      limit: 60,
      sources: "",
    });
  });

  it("reads the log, and warns when nothing new can be logged", async () => {
    invokeMock.mockResolvedValueOnce({
      ok: true,
      summary: "1 events",
      enabled: true,
      access: false,
      items: [event],
    });
    const res = await androidPlatform.direct.missed?.(now - 3_600_000, "WhatsApp", "");
    expect(res?.ok).toBe(true);
    expect(res?.summary).toContain("Class group");
    expect(res?.summary).toContain("Notification access is off");
  });

  it("tells calls, calendar, arrivals and screen reads apart, and hides codes in each", () => {
    const base = { pkg: "", sender: "", verified: false, at: now - 600_000 };
    const text = formatMissed(
      [
        {
          ...base,
          source: "call",
          kind: "missed_call",
          app: "Phone",
          conversation: "Mum",
          text: "",
        },
        {
          ...base,
          source: "calendar",
          kind: "event",
          app: "Calendar",
          conversation: "Physics test",
          text: "Room 4",
        },
        { ...base, source: "arrival", kind: "arrived", app: "", conversation: "", text: "" },
        {
          ...base,
          source: "screen",
          kind: "screen",
          app: "Chrome",
          conversation: "",
          text: "code 123456",
        },
      ],
      now - 3_600_000,
      now,
    );
    expect(text).toContain("Missed call (Phone) · Mum");
    expect(text).toContain("Calendar: Physics test (Room 4)");
    expect(text).toContain("Arrived home");
    expect(text).toContain("On screen in Chrome");
    expect(text).not.toContain("123456");
  });

  it("asks for one source when one is named, and counts any switch as the log being on", async () => {
    invokeMock.mockResolvedValueOnce({
      ok: true,
      summary: "",
      enabled: false,
      on: { calls: true },
      access: true,
      items: [],
    });
    const res = await androidPlatform.direct.missed?.(now - 3_600_000, "", "", "calls");
    expect(res?.ok).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|event_log_query", {
      sinceMs: now - 3_600_000,
      app: "",
      from: "",
      limit: 60,
      sources: "calls",
    });
  });

  it("forgets through the native log and passes its answer on", async () => {
    invokeMock.mockResolvedValueOnce({ ok: true, summary: "Forgot 3 entries.", removed: 3 });
    const res = await androidPlatform.direct.forgetLogged?.({
      app: "WhatsApp",
      person: "Priya",
      about: "",
      source: "",
      hours: 2,
      all: false,
    });
    expect(res?.ok).toBe(true);
    expect(res?.summary).toBe("Forgot 3 entries.");
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|event_log_forget", {
      app: "WhatsApp",
      person: "Priya",
      about: "",
      source: "",
      hours: 2,
      all: false,
    });
  });
});
