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

/** What the words of a "when" say (core/src/language/reminder_time.rs `ReminderWhen`). */
type WhenWords =
  | { kind: "relative"; seconds: number }
  | { kind: "clock"; hour: number; minute: number };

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
}

export function parseReminderDetail(when: string, now: Date = new Date()): ParsedWhen | null {
  const words = coreCall<WhenWords | null>("language.reminder_when", when || "");
  if (!words) return null;
  if (words.kind === "relative")
    return {
      atMillis: now.getTime() + words.seconds * 1000,
      relative: true,
      seconds: words.seconds,
    };
  // Today at that time, or tomorrow once it has passed — with Date's own setters, so a
  // DST change (a skipped or repeated hour) resolves exactly as it always has.
  const target = new Date(now);
  target.setHours(words.hour, words.minute, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
  return {
    atMillis: target.getTime(),
    relative: false,
    seconds: Math.round((target.getTime() - now.getTime()) / 1000),
  };
}

/** Epoch-ms target only — the original signature, kept for callers that don't care
 *  which kind of "when" it was. */
export function parseReminderWhen(when: string, now: Date = new Date()): number | null {
  return parseReminderDetail(when, now)?.atMillis ?? null;
}
