import { describe, expect, it } from "vitest";
import { resolveReminderWhen, type ParsedWhen, type ReminderWhen } from "./reminderTime";

describe("resolveReminderWhen", () => {
  const now = new Date(2026, 0, 1, 10, 0, 0); // Thursday 10:00am, Jan 1 2026
  const at = (when: ReminderWhen) => {
    const p = resolveReminderWhen(when, now);
    return typeof p === "string"
      ? p
      : { at: new Date(p.atMillis).toString().slice(0, 21), alarmRings: p.alarmRings };
  };

  it("counts a countdown from now", () => {
    const p = resolveReminderWhen({ in_seconds: 600 }, now) as ParsedWhen;
    expect(p).toEqual({
      atMillis: now.getTime() + 600_000,
      relative: true,
      seconds: 600,
      alarmRings: true,
    });
  });

  it("puts a time of day at its next occurrence", () => {
    expect(at({ time: "15:30" })).toEqual({ at: "Thu Jan 01 2026 15:30", alarmRings: true });
    expect(at({ time: "9:00" })).toEqual({ at: "Fri Jan 02 2026 09:00", alarmRings: true });
    const p = resolveReminderWhen({ time: "15:30" }, now) as ParsedWhen;
    expect(p.relative).toBe(false);
    expect(p.seconds).toBe(5.5 * 3600);
  });

  it("puts a dated time on that day, and says when an alarm wouldn't ring then", () => {
    expect(at({ time: "09:00", date: "2026-01-02" })).toEqual({
      at: "Fri Jan 02 2026 09:00",
      alarmRings: true,
    });
    expect(at({ time: "11:00", date: "2026-01-02" })).toEqual({
      at: "Fri Jan 02 2026 11:00",
      alarmRings: false,
    });
    expect(at({ time: "11:00", date: "2026-01-01" })).toEqual({
      at: "Thu Jan 01 2026 11:00",
      alarmRings: true,
    });
    expect(at({ time: "09:00", date: "2028-02-29" })).toEqual({
      at: "Tue Feb 29 2028 09:00",
      alarmRings: false,
    });
  });

  it("refuses a moment that has gone", () => {
    expect(at({ time: "09:00", date: "2026-01-01" })).toBe("past");
    expect(at({ time: "09:00", date: "2025-12-31" })).toBe("past");
  });

  it("resolves nothing it can't read as a time or date", () => {
    for (const when of [
      {},
      { time: "3pm" },
      { time: "after lunch" },
      { time: 15 },
      { in_seconds: 0 },
      { in_seconds: "600" },
      { time: "09:00", date: "2027-02-29" },
      { time: "09:00", date: "tomorrow" },
    ])
      expect(at(when)).toBe("missing");
  });
});
