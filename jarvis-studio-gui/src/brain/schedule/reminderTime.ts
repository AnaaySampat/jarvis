/**
 * Parse a natural-language "when" string into a concrete future time. Port of
 * `reference/python-backend-spec/reminders.py`'s `_parse_when`/`_relative_seconds` —
 * same three-tier strategy: an explicit "in N ..." relative time first (so a stray
 * clock token elsewhere can't hijack it), then an absolute clock time (12h or 24h),
 * then a bare relative duration anywhere in the string.
 *
 * The words are parsed in Rust (`core/src/language/reminder_time.rs`). Turning a clock
 * time into a moment stays here: it needs the local time zone and its DST rules, which
 * the WebAssembly core has no database for.
 */

import { coreCall } from "../core";

/** The day a clock time is for (core/src/language/reminder_time.rs `ReminderDay`). */
type ReminderDay =
  | { kind: "ahead"; days: number }
  | { kind: "weekday"; weekday: number }
  | { kind: "date"; month: number; day: number; year?: number };

/** What the words of a "when" say (core/src/language/reminder_time.rs `ReminderWhen`). */
type WhenWords =
  | { kind: "relative"; seconds: number }
  | { kind: "clock"; hour: number; minute: number; day?: ReminderDay };

/**
 * A parsed "when", including WHICH kind it was.
 *
 * The kind matters because the two map to different Clock primitives. An absolute
 * time is an alarm. A relative one is a countdown, and forcing it through an alarm
 * loses the seconds: at 21:30:10, "in 30 seconds" resolves to 21:30:40, whose
 * HH:MM is 21:30 — a minute that has already begun, so the Clock schedules it for
 * TOMORROW. Timers have no such problem, and are what the user meant anyway.
 */
export interface ParsedWhen {
  /** Epoch ms of the target moment. */
  atMillis: number;
  /** True for "in N minutes" style input, false for "at 3pm". */
  relative: boolean;
  /** Seconds from `now` to the target — the timer length, for relative input. */
  seconds: number;
  /**
   * An alarm set for this time of day would ring at exactly this moment: its next
   * occurrence. False when the words put the time on a later day ("tomorrow at 9"
   * said at 8, "on Friday"), where a Clock alarm, which only takes HH:MM, would ring
   * early. Always true for a countdown.
   */
  alarmRings: boolean;
}

export function parseReminderDetail(when: string, now: Date = new Date()): ParsedWhen | null {
  const words = coreCall<WhenWords | null>("language.reminder_when", when || "");
  if (!words) return null;
  if (words.kind === "relative")
    return {
      atMillis: now.getTime() + words.seconds * 1000,
      relative: true,
      seconds: words.seconds,
      alarmRings: true,
    };
  // Today at that time, or tomorrow once it has passed — with Date's own setters, so a
  // DST change (a skipped or repeated hour) resolves exactly as it always has.
  const next = new Date(now);
  next.setHours(words.hour, words.minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  const target = words.day ? onDay(words.day, words.hour, words.minute, now) : next;
  if (!target) return null;
  return {
    atMillis: target.getTime(),
    relative: false,
    seconds: Math.round((target.getTime() - now.getTime()) / 1000),
    alarmRings: target.getTime() === next.getTime(),
  };
}

/** The moment `hour:minute` on the day the words named, or null for a date that doesn't
 *  exist (30 February) or a dated year already gone. */
function onDay(day: ReminderDay, hour: number, minute: number, now: Date): Date | null {
  if (day.kind === "date") {
    const at = (year: number): Date | null => {
      const t = new Date(year, day.month - 1, day.day, hour, minute, 0, 0);
      return t.getMonth() === day.month - 1 && t.getDate() === day.day ? t : null;
    };
    const year = day.year ?? now.getFullYear();
    const t = at(year);
    if (t && t.getTime() > now.getTime()) return t;
    // A date without a year that has passed this year is next year's ("25 December"
    // said on the 26th); one with a year is simply gone. 29 February skips to a leap
    // year at most four years on.
    if (day.year !== undefined) return null;
    for (let y = year + 1; y <= year + 4; y++) {
      const later = at(y);
      if (later) return later;
    }
    return null;
  }
  const t = new Date(now);
  t.setHours(hour, minute, 0, 0);
  if (day.kind === "ahead") {
    t.setDate(t.getDate() + day.days);
    return t;
  }
  t.setDate(t.getDate() + ((day.weekday - now.getDay() + 7) % 7));
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 7);
  return t;
}

/** Epoch-ms target only — the original signature, kept for callers that don't care
 *  which kind of "when" it was. */
export function parseReminderWhen(when: string, now: Date = new Date()): number | null {
  return parseReminderDetail(when, now)?.atMillis ?? null;
}
