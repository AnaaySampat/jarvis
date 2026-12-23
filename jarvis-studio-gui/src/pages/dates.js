/* dates.js — days and times as the phone's pages say them. */

const sameDay = (a, b) => a.toDateString() === b.toDateString();

/** "Today", "Yesterday", "3 December", and the year when it isn't this one; "" when the day
 *  isn't known. `now` comes from the caller: a render doesn't read the clock. */
export function dayWords(ts, now) {
  if (!ts) return "";
  const d = new Date(ts);
  const today = new Date(now);
  if (sameDay(d, today)) return "Today";
  if (sameDay(d, new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)))
    return "Yesterday";
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** The same inside a sentence: "today", "on 3 December". */
export function onDay(ts, now) {
  const day = dayWords(ts, now);
  return day === "Today" || day === "Yesterday" ? day.toLowerCase() : day && `on ${day}`;
}

/** A day still to come: "Today", "Tomorrow", "Friday 1 January". */
export function dayAhead(ts, now) {
  const d = new Date(ts);
  const today = new Date(now);
  if (sameDay(d, today)) return "Today";
  if (sameDay(d, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)))
    return "Tomorrow";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}

/** "7:30", "22:30": the 24-hour clock routines and missions are kept in ("07:30"). */
export const clock = (hhmm) => String(hhmm ?? "").replace(/^0(?=\d:)/, "");

/** The same for a moment. */
export function clockAt(ts) {
  const d = new Date(ts);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}
