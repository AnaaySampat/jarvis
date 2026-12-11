/**
 * The weekday lists, mirroring the core's (`schedule::WEEKDAYS`, `schedule::DAY_NAMES`):
 * tool definitions are built at import time, when the core may not be called, so they
 * keep this copy, and `weekdays.test.ts` checks it against the core.
 */

/** The weekday codes a `days` list holds, Monday first. */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** The weekday names, Monday first: the agenda's day keys. */
export const DAY_NAMES = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

/** The code for a `getDay()` number (0 = Sunday). */
export const dayCode = (getDay: number): string => WEEKDAYS[(getDay + 6) % 7]!;

/** The name for a `getDay()` number (0 = Sunday). */
export const dayName = (getDay: number): string => DAY_NAMES[(getDay + 6) % 7]!;
