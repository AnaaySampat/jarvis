/**
 * Clock routing: everything time-based must reach the phone's real Clock app.
 *
 * The rule these pin down is "no internal timers" — JARVIS must not keep time in
 * its own process, because such a timer is invisible to the user, uneditable, and
 * dies on reboot. So the checks assert the platform CLOCK calls happen, and that a
 * reminder still lands on the agenda alongside its alarm. The one exception is a
 * reminder on a later day, which no Clock alarm can hold: that is the phone's own
 * exact alarm (remindAt), re-armed after a reboot, on the agenda, and cancelled with
 * its agenda row.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatch, type DispatchDeps } from "./dispatch";
import { toSpec } from "./registry";
import { runSchedule } from "../schedule/store";
import type { Platform } from "../platform";
import type { BrainConfig } from "../config";
import type { ToolResult } from "../types";

function makeDeps(over: Partial<BrainConfig> = {}) {
  const clock = {
    setAlarm: vi.fn(async () => ({ ok: true, summary: "Alarm set for 07:30 in your clock app." })),
    setTimer: vi.fn(async () => ({ ok: true, summary: "Timer started for 5 minutes." })),
    showAlarms: vi.fn(async () => ({ ok: true, summary: "Opened your alarms." })),
    showTimers: vi.fn(async () => ({ ok: true, summary: "Opened your timers." })),
    dismissTimer: vi.fn(async () => ({ ok: true, summary: "Timer dismissed." })),
    remindAt: vi.fn(async () => ({
      ok: true,
      summary: "Reminder scheduled (1 waiting).",
      exact: true,
      notifications: true,
    })),
    cancelReminder: vi.fn(async () => true),
  };
  const calendar = {
    // eventId is optional on the real interface — the permission-less fallback
    // opens a picker and has no id to give back, which this mock must be able
    // to express or the "calendar refused" case can't be tested.
    add: vi.fn(async (): Promise<{ ok: boolean; summary: string; eventId?: number }> => ({
      ok: true,
      summary: "Added to your calendar.",
      eventId: 42,
    })),
    remove: vi.fn(async () => ({ ok: true, summary: "Removed from your calendar." })),
    show: vi.fn(async () => ({ ok: true, summary: "Opened your calendar." })),
  };
  const platform = { clock, calendar } as unknown as Platform;
  const config: BrainConfig = { tier: "groq", model: "m", keys: { groq: ["k"] }, ...over };
  return { clock, calendar, deps: { platform, config } as unknown as DispatchDeps };
}

describe("tool lowering", () => {
  it("lowers set_timer to a clock spec", () => {
    expect(toSpec("set_timer", { seconds: 300, label: "pasta" })).toEqual({
      type: "clock",
      do: "timer",
      seconds: 300,
      label: "pasta",
    });
  });

  it("lowers set_alarm to a clock spec, repeat days included", () => {
    expect(toSpec("set_alarm", { hour: 7, minute: 30, label: "gym", days: "weekdays" })).toEqual({
      type: "clock",
      do: "alarm",
      hour: 7,
      minute: 30,
      label: "gym",
      days: "weekdays",
    });
  });
});

describe("clock dispatch", () => {
  it("does not report a saved alarm when native only accepted the intent", async () => {
    const { clock, deps } = makeDeps();
    clock.setAlarm.mockResolvedValueOnce({
      ok: true,
      summary: "Sent the alarm request. Check Clock.",
      verification: { status: "unverified", method: "android_clock_intent_accepted" },
    } as ToolResult);
    expect(await dispatch({ type: "clock", do: "alarm", hour: 7, minute: 0 }, deps)).toMatchObject({
      ok: false,
      error: "unverified_success",
    });
  });
  it("starts a timer in the Clock app", async () => {
    const { clock, deps } = makeDeps();
    const r = await dispatch({ type: "clock", do: "timer", seconds: 300, label: "pasta" }, deps);
    expect(clock.setTimer).toHaveBeenCalledWith(300, "pasta");
    expect(r.ok).toBe(true);
  });

  it("sets an alarm in the Clock app", async () => {
    const { clock, deps } = makeDeps();
    await dispatch(
      { type: "clock", do: "alarm", hour: 7, minute: 30, label: "gym", days: "" },
      deps,
    );
    expect(clock.setAlarm).toHaveBeenCalledWith(7, 30, "gym", "");
  });

  it("asks instead of guessing when the length or time is missing", async () => {
    const { clock, deps } = makeDeps();
    const noLength = await dispatch({ type: "clock", do: "timer", seconds: 0 }, deps);
    expect(noLength.ok).toBe(false);
    const noTime = await dispatch({ type: "clock", do: "alarm", hour: -1 }, deps);
    expect(noTime.ok).toBe(false);
    expect(clock.setTimer).not.toHaveBeenCalled();
    expect(clock.setAlarm).not.toHaveBeenCalled();
  });

  it("rejects an hour outside 0-23 rather than passing it to the Clock", async () => {
    const { clock, deps } = makeDeps();
    const r = await dispatch({ type: "clock", do: "alarm", hour: 25, minute: 0 }, deps);
    expect(r.ok).toBe(false);
    expect(clock.setAlarm).not.toHaveBeenCalled();
  });

  it("opens the alarm and timer lists", async () => {
    const { clock, deps } = makeDeps();
    await dispatch({ type: "clock", do: "show_alarms" }, deps);
    await dispatch({ type: "clock", do: "show_timers" }, deps);
    await dispatch({ type: "clock", do: "dismiss_timer" }, deps);
    expect(clock.showAlarms).toHaveBeenCalled();
    expect(clock.showTimers).toHaveBeenCalled();
    expect(clock.dismissTimer).toHaveBeenCalled();
  });
});

describe("reminders", () => {
  // Thursday 3 December 2026, at the hour each test needs. Only Date is faked: the
  // handler awaits real promises.
  const at = (hour: number) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 3, hour, 0, 0));
    const week = ["thursday", "friday", "saturday", "sunday", "monday", "tuesday", "wednesday"];
    for (const day of week) runSchedule({ do: "clear", day });
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sets a real Clock alarm and puts it on the agenda", async () => {
    at(10);
    const { clock, deps } = makeDeps();
    const r = await dispatch({ type: "reminder", time: "15:00", text: "call mum" }, deps);
    expect(r.ok).toBe(true);
    expect(clock.setAlarm).toHaveBeenCalledWith(15, 0, "call mum");
    expect(runSchedule({ do: "get", day: "today" }).summary).toMatch(/1 item/);
  });

  it("files a time that has passed today under tomorrow, where its alarm rings", async () => {
    at(18);
    const { clock, deps } = makeDeps();
    await dispatch({ type: "reminder", time: "09:00", text: "standup" }, deps);
    expect(clock.setAlarm).toHaveBeenCalledWith(9, 0, "standup");
    expect(runSchedule({ do: "get", day: "today" }).summary).toMatch(/Nothing/);
    expect(runSchedule({ do: "get", day: "tomorrow" }).summary).toMatch(/1 item/);
  });

  it("never sets an alarm that would ring a day early: the phone's own alarm notifies", async () => {
    // "Tomorrow at 9" said at 8: an HH:MM alarm would ring in an hour. Live-shaped:
    // the TESTS-NEEDED "remind me at 7:30 tomorrow" check.
    at(8);
    const { clock, deps } = makeDeps();
    const r = await dispatch(
      { type: "reminder", time: "09:00", date: "2026-12-04", text: "pay rent" },
      deps,
    );
    expect(clock.setAlarm).not.toHaveBeenCalled();
    expect(clock.setTimer).not.toHaveBeenCalled();
    const moment = new Date(2026, 11, 4, 9, 0, 0).getTime();
    expect(clock.remindAt).toHaveBeenCalledWith(`${moment}|pay rent`, "pay rent", moment);
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/I'll notify you on Friday 4 December at 09:00\.$/);
    expect(runSchedule({ do: "get", day: "friday" }).summary).toMatch(/1 item/);
    expect(runSchedule({ do: "get", day: "today" }).summary).toMatch(/Nothing/);
  });

  it("puts a weekday reminder on that day's agenda", async () => {
    at(8);
    const { clock, deps } = makeDeps();
    const r = await dispatch(
      { type: "reminder", time: "17:00", date: "2026-12-07", text: "submit the report" },
      deps,
    );
    expect(clock.setAlarm).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/Monday 7 December at 17:00/);
    expect(runSchedule({ do: "get", day: "monday" }).summary).toMatch(/1 item/);
  });

  it("says when Android may hold a later-day reminder a few minutes", async () => {
    at(8);
    const { clock, deps } = makeDeps();
    clock.remindAt.mockResolvedValueOnce({
      ok: true,
      summary: "Reminder scheduled (1 waiting).",
      exact: false,
      notifications: true,
    });
    const r = await dispatch(
      { type: "reminder", time: "09:00", date: "2026-12-04", text: "pay rent" },
      deps,
    );
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/a few minutes late/);
  });

  it("never claims a later-day reminder whose notification can't show", async () => {
    at(8);
    const { clock, deps } = makeDeps();
    clock.remindAt.mockResolvedValueOnce({
      ok: true,
      summary: "Reminder scheduled (1 waiting).",
      exact: true,
      notifications: false,
    });
    const r = await dispatch(
      { type: "reminder", time: "09:00", date: "2026-12-04", text: "pay rent" },
      deps,
    );
    expect(r).toMatchObject({ ok: false, error: "unverified_reminder" });
    expect(r.summary).toMatch(/notifications are turned off.*Nothing will ring/);
    expect(r.data).toMatchObject({ remaining: ["Turn on notifications for JARVIS"] });
    // The agenda entry really was written, so it's reported as done.
    expect(runSchedule({ do: "get", day: "friday" }).summary).toMatch(/1 item/);
  });

  it("files a later-day reminder on the agenda and says nothing rings off the phone", async () => {
    at(8);
    const { clock, deps } = makeDeps();
    clock.remindAt.mockResolvedValueOnce({
      ok: false,
      summary: "Reminders on a later day are only available in the phone app.",
      exact: false,
      notifications: false,
    });
    const r = await dispatch(
      { type: "reminder", time: "09:00", date: "2026-12-04", text: "pay rent" },
      deps,
    );
    expect(r).toMatchObject({ ok: false, error: "unverified_reminder" });
    expect(r.summary).toMatch(/only available in the phone app.*Nothing will ring/);
    expect(r.summary).toMatch(/Friday 4 December at 09:00/);
    expect(runSchedule({ do: "get", day: "friday" }).summary).toMatch(/1 item/);
  });

  it("cancels a later-day reminder's notification with its agenda row", async () => {
    at(8);
    const { clock, deps } = makeDeps({ calendarSync: false });
    await dispatch({ type: "reminder", time: "09:00", date: "2026-12-04", text: "pay rent" }, deps);
    const r = await dispatch(
      { type: "schedule", do: "remove", day: "friday", match: "pay rent" },
      deps,
    );
    const moment = new Date(2026, 11, 4, 9, 0, 0).getTime();
    expect(clock.cancelReminder).toHaveBeenCalledWith(`${moment}|pay rent`);
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/notification is cancelled too/);
  });

  it("cancels a later-day reminder from its list, agenda row included", async () => {
    at(8);
    const { clock, deps } = makeDeps({ calendarSync: false });
    await dispatch({ type: "reminder", time: "09:00", date: "2026-12-04", text: "pay rent" }, deps);
    const moment = new Date(2026, 11, 4, 9, 0, 0).getTime();
    const r = await dispatch({ type: "reminder", do: "cancel", id: `${moment}|pay rent` }, deps);
    expect(clock.cancelReminder).toHaveBeenCalledWith(`${moment}|pay rent`);
    expect(r).toMatchObject({ ok: true });
    expect(r.summary).toMatch(/Cancelled the reminder “pay rent”\. It's off the agenda too\./);
    expect(runSchedule({ do: "get", day: "friday" }).summary).not.toMatch(/1 item/);
  });

  it("says so when the phone had no such reminder to cancel", async () => {
    at(8);
    const { clock, deps } = makeDeps();
    clock.cancelReminder.mockResolvedValueOnce(false);
    const r = await dispatch({ type: "reminder", do: "cancel", id: "123|gone" }, deps);
    expect(r).toMatchObject({ ok: false });
    expect(r.summary).toMatch(/already rung or was cancelled/);
    const bad = await dispatch({ type: "reminder", do: "cancel", id: "nope" }, deps);
    expect(bad.ok).toBe(false);
  });

  it("leaves reminders alone when an ordinary agenda row goes", async () => {
    at(8);
    const { clock, deps } = makeDeps({ calendarSync: false });
    runSchedule({ do: "add", day: "friday", time: "09:00", task: "dentist" });
    const r = await dispatch(
      { type: "schedule", do: "remove", day: "friday", match: "dentist" },
      deps,
    );
    expect(r.ok).toBe(true);
    expect(clock.cancelReminder).not.toHaveBeenCalled();
  });

  it("sets the alarm when tomorrow's time is the next one round", async () => {
    at(22);
    const { clock, deps } = makeDeps();
    const r = await dispatch(
      { type: "reminder", time: "07:00", date: "2026-12-04", text: "gym" },
      deps,
    );
    expect(clock.setAlarm).toHaveBeenCalledWith(7, 0, "gym");
    expect(r.ok).toBe(true);
    expect(runSchedule({ do: "get", day: "friday" }).summary).toMatch(/1 item/);
  });

  it("notifies on a date weeks away, and says the agenda can't hold it", async () => {
    at(8);
    const { clock, deps } = makeDeps();
    const r = await dispatch(
      { type: "reminder", time: "09:00", date: "2026-12-25", text: "call grandma" },
      deps,
    );
    expect(clock.setAlarm).not.toHaveBeenCalled();
    expect(clock.remindAt).toHaveBeenCalledOnce();
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/^I'll notify you on Friday 25 December at 09:00\./);
    expect(r.summary).toMatch(/too far off for the agenda/);
  });

  it("uses a TIMER for a countdown, never an alarm", async () => {
    // An alarm keeps only HH:MM. "in 30 seconds" lands inside the current minute,
    // which the Clock treats as already past and schedules for TOMORROW.
    const { clock, deps } = makeDeps();
    const r = await dispatch({ type: "reminder", in_seconds: 30, text: "stir" }, deps);
    expect(clock.setTimer).toHaveBeenCalledWith(30, "stir");
    expect(clock.setAlarm).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });

  it("uses a timer for minute-scale countdowns too", async () => {
    const { clock, deps } = makeDeps();
    await dispatch({ type: "reminder", in_seconds: 600, text: "pasta" }, deps);
    expect(clock.setTimer).toHaveBeenCalledWith(600, "pasta");
    expect(clock.setAlarm).not.toHaveBeenCalled();
  });

  it("files and sets nothing for a time it can't have", async () => {
    at(10);
    const { clock, deps } = makeDeps();
    const vague = await dispatch({ type: "reminder", time: "sometime later", text: "x" }, deps);
    expect(vague).toMatchObject({ ok: false });
    expect(vague.summary).toMatch(/When should I remind you/);
    const gone = await dispatch(
      { type: "reminder", time: "09:00", date: "2026-12-03", text: "x" },
      deps,
    );
    expect(gone).toMatchObject({ ok: false, summary: "That time has already passed." });
    expect(clock.setAlarm).not.toHaveBeenCalled();
    expect(clock.setTimer).not.toHaveBeenCalled();
    expect(runSchedule({ do: "get", day: "today" }).summary).toMatch(/Nothing/);
  });

  it("still reports the agenda entry when the Clock refuses", async () => {
    const { clock, deps } = makeDeps();
    clock.setAlarm.mockResolvedValueOnce({ ok: false, summary: "No clock app." });
    const r = await dispatch({ type: "reminder", time: "09:00", text: "standup" }, deps);
    // The agenda write really happened, so don't claim total failure — but do
    // surface that the alarm part didn't.
    expect(r.summary).toMatch(/No clock app/);
    expect(r.ok).toBe(false);
  });
});

describe("calendar mirroring", () => {
  it("reconciles a late calendar receipt without adding a second event or agenda item", async () => {
    const { calendar, deps } = makeDeps();
    runSchedule({ do: "clear", day: "today" });
    calendar.add.mockResolvedValueOnce({
      ok: false,
      summary: "Calendar receipt unavailable.",
      nativeOutcomeId: "calendar-1",
      error: "native_outcome_unknown",
    } as ToolResult);
    deps.platform.reconcileOutcome = vi.fn(async () => ({
      ok: true,
      summary: "Saved event.",
      eventId: 7429,
    }));
    const reply = await dispatch(
      { type: "schedule", do: "add", day: "today", time: "18:00", task: "late calendar test" },
      deps,
    );
    expect(reply).toMatchObject({
      ok: false,
      nativeOutcomeId: "calendar-1",
      error: "native_outcome_unknown",
    });
    expect(await reply.reconcileOutcome!()).toMatchObject({ ok: true });
    expect(calendar.add).toHaveBeenCalledOnce();
    expect(runSchedule({ do: "get", day: "today" }).summary).toContain("1 item");
    expect(
      runSchedule({ do: "remove", day: "today", match: "late calendar test" }).item
        ?.calendarEventId,
    ).toBe(7429);
  });

  it("keeps a late receipt unverified when its agenda row is ambiguous", async () => {
    const { calendar, deps } = makeDeps();
    runSchedule({ do: "clear", day: "today" });
    runSchedule({ do: "add", day: "today", time: "18:00", task: "ambiguous event" });
    calendar.add.mockResolvedValueOnce({
      ok: false,
      summary: "No receipt.",
      nativeOutcomeId: "calendar-2",
    } as ToolResult);
    deps.platform.reconcileOutcome = vi.fn(async () => ({
      ok: true,
      summary: "Saved event.",
      eventId: 7430,
    }));
    const reply = await dispatch(
      { type: "schedule", do: "add", day: "today", time: "18:00", task: "ambiguous event" },
      deps,
    );
    expect(await reply.reconcileOutcome!()).toMatchObject({
      ok: false,
      error: "native_outcome_unknown",
    });
    expect(calendar.add).toHaveBeenCalledOnce();
    runSchedule({ do: "clear", day: "today" });
  });
  it("writes an agenda add into the real calendar and keeps the event id", async () => {
    const { calendar, deps } = makeDeps();
    runSchedule({ do: "clear", day: "monday" });
    const r = await dispatch(
      { type: "schedule", do: "add", day: "monday", time: "18:00", task: "gym" },
      deps,
    );
    expect(calendar.add).toHaveBeenCalledWith("gym", expect.any(Number));
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/calendar/i);
    // The id must be stored, or a later remove orphans the real event.
    const removed = runSchedule({ do: "remove", day: "monday", match: "gym" });
    expect(removed.item?.calendarEventId).toBe(42);
  });

  it("keeps the agenda entry when the calendar refuses, and says so", async () => {
    // The local store is the source of truth — a declined permission must not
    // lose the item, and must not be reported as a success either.
    const { calendar, deps } = makeDeps();
    calendar.add.mockResolvedValueOnce({ ok: false, summary: "No calendar permission." });
    runSchedule({ do: "clear", day: "tuesday" });
    const r = await dispatch(
      { type: "schedule", do: "add", day: "tuesday", time: "09:00", task: "standup" },
      deps,
    );
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/No calendar permission/);
    expect(runSchedule({ do: "get", day: "tuesday" }).summary).toMatch(/1 item/);
  });

  it("deletes the real event when the agenda item is removed", async () => {
    const { calendar, deps } = makeDeps();
    runSchedule({ do: "clear", day: "wednesday" });
    await dispatch(
      { type: "schedule", do: "add", day: "wednesday", time: "12:00", task: "lunch" },
      deps,
    );
    await dispatch({ type: "schedule", do: "remove", day: "wednesday", match: "lunch" }, deps);
    expect(calendar.remove).toHaveBeenCalledWith(42);
  });

  it("does nothing to the calendar when the user turned mirroring off", async () => {
    const { calendar, deps } = makeDeps({ calendarSync: false });
    runSchedule({ do: "clear", day: "thursday" });
    const r = await dispatch(
      { type: "schedule", do: "add", day: "thursday", time: "08:00", task: "run" },
      deps,
    );
    expect(calendar.add).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });

  it("skips the calendar for an item with no usable time", async () => {
    const { calendar, deps } = makeDeps();
    const r = await dispatch({ type: "schedule", do: "add", day: "friday", task: "someday" }, deps);
    expect(calendar.add).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });
});
