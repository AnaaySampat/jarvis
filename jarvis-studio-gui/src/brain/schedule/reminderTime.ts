/**
 * When a reminder fires, from set_reminder's typed arguments: a countdown
 * (`in_seconds`), or a time of day (`time`, HH:MM) with an optional later `date`
 * (YYYY-MM-DD). The model reads the user's words; nothing here parses a sentence.
 *
 * The core checks the parts (`schedule.clock_time`, `schedule.iso_date`). Turning them
 * into a moment stays here: it needs the local time zone and its DST rules, which the
 * WebAssembly core has no database for.
 */

import { coreCall } from "../core";

/** set_reminder's arguments that say when. */
export interface ReminderWhen {
  in_seconds?: unknown;
  time?: unknown;
  date?: unknown;
}

/**
 * A resolved "when", including WHICH kind it was.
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
  /** True for a countdown (`in_seconds`), false for a time of day. */
  relative: boolean;
  /** Seconds from `now` to the target — the timer length, for a countdown. */
  seconds: number;
  /**
   * An alarm set for this time of day would ring at exactly this moment: its next
   * occurrence. False when the date puts the time on a later day, where a Clock alarm,
   * which only takes HH:MM, would ring early. Always true for a countdown.
   */
  alarmRings: boolean;
}

/** Why a "when" didn't resolve: nothing usable was given, or the moment has passed. */
export type WhenProblem = "missing" | "past";

export function resolveReminderWhen(
  when: ReminderWhen,
  now: Date = new Date(),
): ParsedWhen | WhenProblem {
  const seconds = when.in_seconds;
  if (typeof seconds === "number" && Number.isInteger(seconds) && seconds > 0)
    return { atMillis: now.getTime() + seconds * 1000, relative: true, seconds, alarmRings: true };
  const clock =
    typeof when.time === "string"
      ? coreCall<{ hour: number; minute: number } | null>("schedule.clock_time", when.time)
      : null;
  if (!clock) return "missing";
  // The next time the clock shows it: today, or tomorrow once it has passed — with
  // Date's own setters, so a DST change (a skipped or repeated hour) resolves exactly
  // as the Clock app will.
  const next = new Date(now);
  next.setHours(clock.hour, clock.minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  let target = next;
  if (typeof when.date === "string" && when.date.trim()) {
    const day = coreCall<{ year: number; month: number; day: number } | null>(
      "schedule.iso_date",
      when.date,
    );
    if (!day) return "missing";
    target = new Date(day.year, day.month - 1, day.day, clock.hour, clock.minute, 0, 0);
    if (target.getTime() <= now.getTime()) return "past";
  }
  return {
    atMillis: target.getTime(),
    relative: false,
    seconds: Math.round((target.getTime() - now.getTime()) / 1000),
    alarmRings: target.getTime() === next.getTime(),
  };
}
