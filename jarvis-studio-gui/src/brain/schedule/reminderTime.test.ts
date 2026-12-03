import { describe, expect, it } from "vitest";
import { parseReminderDetail, parseReminderWhen } from "./reminderTime";

describe("parseReminderWhen", () => {
  const now = new Date(2026, 0, 1, 10, 0, 0); // Thursday 10:00am, Jan 1 2026

  it("parses 'in N minutes'", () => {
    const t = parseReminderWhen("in 10 minutes", now);
    expect(t).toBe(now.getTime() + 10 * 60 * 1000);
  });

  it("parses 'in 1 hour 30 minutes'", () => {
    const t = parseReminderWhen("in 1 hour 30 minutes", now);
    expect(t).toBe(now.getTime() + (3600 + 30 * 60) * 1000);
  });

  it("parses a 12-hour clock time later today", () => {
    const t = parseReminderWhen("at 3pm", now);
    const expected = new Date(now);
    expected.setHours(15, 0, 0, 0);
    expect(t).toBe(expected.getTime());
  });

  it("rolls a 12-hour clock time that has already passed to tomorrow", () => {
    const t = parseReminderWhen("at 9am", now);
    const expected = new Date(now);
    expected.setDate(expected.getDate() + 1);
    expected.setHours(9, 0, 0, 0);
    expect(t).toBe(expected.getTime());
  });

  it("parses a 24-hour clock time with minutes", () => {
    const t = parseReminderWhen("15:30", now);
    const expected = new Date(now);
    expected.setHours(15, 30, 0, 0);
    expect(t).toBe(expected.getTime());
  });

  it("parses an hour-only 'at N' as the top of that hour", () => {
    const t = parseReminderWhen("at 8", now);
    const expected = new Date(now);
    expected.setDate(expected.getDate() + 1); // 8am already passed today
    expected.setHours(8, 0, 0, 0);
    expect(t).toBe(expected.getTime());
  });

  it("prefers an explicit 'in N' over a stray clock-like token elsewhere", () => {
    const t = parseReminderWhen("remind me in 5 minutes about the 6pm meeting", now);
    expect(t).toBe(now.getTime() + 5 * 60 * 1000);
  });

  it("falls back to a bare relative duration anywhere in the string", () => {
    const t = parseReminderWhen("5 min", now);
    expect(t).toBe(now.getTime() + 5 * 60 * 1000);
  });

  it("returns null for an empty or unparseable string", () => {
    expect(parseReminderWhen("", now)).toBeNull();
    expect(parseReminderWhen("whenever", now)).toBeNull();
  });

  it("puts a time on the day the words name", () => {
    // now: Thursday 1 January 2026, 10:00.
    const day = (when: string) => {
      const p = parseReminderDetail(when, now);
      return p && { at: new Date(p.atMillis).toString().slice(0, 21), alarmRings: p.alarmRings };
    };
    expect(day("tomorrow at 9am")).toEqual({ at: "Fri Jan 02 2026 09:00", alarmRings: true });
    expect(day("tomorrow at 11am")).toEqual({ at: "Fri Jan 02 2026 11:00", alarmRings: false });
    expect(day("on thursday at 9am")).toEqual({ at: "Thu Jan 08 2026 09:00", alarmRings: false });
    expect(day("on thursday at 11am")).toEqual({ at: "Thu Jan 01 2026 11:00", alarmRings: true });
    expect(day("on wednesday at 8")).toEqual({ at: "Wed Jan 07 2026 08:00", alarmRings: false });
    expect(day("1 january at 9am")).toEqual({ at: "Fri Jan 01 2027 09:00", alarmRings: false });
    expect(day("29 february at 9am")).toEqual({ at: "Tue Feb 29 2028 09:00", alarmRings: false });
    expect(day("in 3 days at 10:00")).toEqual({ at: "Sun Jan 04 2026 10:00", alarmRings: false });
    expect(day("2026-01-01T12:00:00")).toEqual({ at: "Thu Jan 01 2026 12:00", alarmRings: true });
  });

  it("returns null for a date that doesn't exist or has gone", () => {
    expect(parseReminderWhen("31 april at 9am", now)).toBeNull();
    expect(parseReminderWhen("2025-12-31 09:00", now)).toBeNull();
    expect(parseReminderWhen("next week at 9am", now)).toBeNull();
  });

  it("marks every countdown as one a timer can ring for", () => {
    expect(parseReminderDetail("in 2 hours", now)?.alarmRings).toBe(true);
  });
});
