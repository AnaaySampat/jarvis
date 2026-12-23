/* routineDraft.js — a routine as its page edits it, the way back to what routines.ts saves, and its
   days in words. */

import { parseDays } from "../../brain/schedule/routines";
import { dayCode, dayName } from "../../brain/schedule/weekdays";

export const WEEK = [1, 2, 3, 4, 5, 6, 0]; // getDay() indexes, Monday first
export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** `when`: "ask" | "time" | "home". `days` are getDay() numbers. */
export function draftOf(r) {
  return {
    name: r?.name ?? "",
    prompt: r?.prompt ?? "",
    when: r?.trigger === "home" ? "home" : r?.time ? "time" : "ask",
    time: r?.time ?? "",
    days: [...(parseDays((r?.days || "daily").trim().toLowerCase()) ?? WEEK)],
    // Its notification filled in with a read-only briefing (RoutineBrief.kt, MASTERPLAN F1).
    brief: r?.brief === true,
    // Runs by itself at its time with JARVIS closed, when every step compiles to a safe
    // native one (PlanRunner.kt, MASTERPLAN F2). Off unless the user turns it on.
    background: r?.background === true,
  };
}

/** What saveRoutine takes. The two choices about the notification only exist at a time. */
export function inputOf(d) {
  const timed = d.when === "time" && Boolean(d.time);
  return {
    name: d.name,
    prompt: d.prompt,
    time: timed ? d.time : "",
    days: WEEK.filter((i) => d.days.includes(i)).map(dayCode),
    at_home: d.when === "home",
    brief: timed && d.brief,
    background: timed && d.background,
  };
}

export const daySet = (spec) => [...(parseDays(spec) ?? WEEK)];
const covers = (days, spec) => {
  const set = parseDays(spec);
  return set?.size === days.length && days.every((d) => set.has(d));
};
/** Which of the ready-made choices the days are, or "custom". */
export const modeOf = (days) =>
  ["daily", "weekdays", "weekends"].find((m) => covers(days, m)) ?? "custom";

/** "Every day", "On weekdays", "At weekends", "On Mondays", "On Mondays and Fridays". */
export function daysWords(days) {
  const mode = modeOf(days);
  if (mode === "daily") return "Every day";
  if (mode === "weekdays") return "On weekdays";
  if (mode === "weekends") return "At weekends";
  const names = WEEK.filter((i) => days.includes(i)).map((i) => `${cap(dayName(i))}s`);
  if (names.length < 2) return `On ${names[0] ?? "no day"}`;
  return `On ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
/** The same under a name in the list: "Every day", "Weekdays", "Mon, Wed, Fri". */
export function daysShort(days) {
  const mode = modeOf(days);
  if (mode === "daily") return "Every day";
  if (mode !== "custom") return cap(mode);
  return WEEK.filter((i) => days.includes(i))
    .map((i) => cap(dayName(i).slice(0, 3)))
    .join(", ");
}
