/* timetableWords.js — a class timetable's days, lessons and tests in words. */
import { loadStudy, nextTest, unanswered } from "../../brain/study/store";
import { clock, dayAhead } from "../dates";

const noon = (iso) => new Date(`${iso}T12:00:00`);

/** "Saturday 26 December". */
export const dayName = (iso) =>
  noon(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

/** The same, or "Today" and "Tomorrow". */
export const ahead = (iso, now) => dayAhead(noon(iso).getTime(), now);

export const classSub = (c) =>
  [c.kind === "test" && "Test", `until ${clock(c.end)}`, c.note].filter(Boolean).join(", ");

/** "UT-4 MAIN Test, on Tuesday 3 November at 9:00". */
export function testLine(test, now) {
  const day = ahead(test.date, now);
  const when = /^To/.test(day) ? day.toLowerCase() : `on ${day}`;
  return `${test.class.topic}, ${when} at ${clock(test.class.start)}`;
}

/** Under "Timetable" on the Today page. */
export function timetableLine(now) {
  const study = loadStudy();
  if (!study.days.length) return "Add the PDF your class sends you";
  const left = unanswered(study).length;
  if (left) return `${left} ${left === 1 ? "topic" : "topics"} to tell me about`;
  const test = nextTest(study.days);
  return test ? testLine(test, now) : "No test on it";
}
