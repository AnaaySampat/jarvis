/* The class timetable and how its topics went (JEE Missions). Decisions are the core's
 * `study` domain; this module keeps the days and answers in this phone's storage and puts
 * lectures and revision into the agenda (schedule/store.ts, the one agenda). What is weak is
 * only ever what the user said was. Asking in the evening is evening.ts, which needs the phone:
 * nothing here may import `platform` (the tool list imports this, and `platform` the tool list). */

import { coreCall } from "../core";
import { makeKV, readJson, writeJson } from "../memory/store";
import {
  changeAgenda,
  dateOfDay,
  localISODate,
  readAgenda,
  type ScheduleItem,
} from "../schedule/store";
import type { ToolResult } from "../types";
import type { TextBox } from "./pdfText";

export interface StudyClass {
  kind: "lecture" | "test";
  topic: string;
  note: string;
  start: string;
  end: string;
}
export interface StudyDay {
  date: string;
  classes: StudyClass[];
  off: string;
  doubts: { who: string; start: string; end: string }[];
}
export interface StudyWeek {
  batch: string;
  from: string;
  to: string;
  days: StudyDay[];
}
export interface SheetReading {
  ok: boolean;
  problem?: "layout" | "days" | "empty";
  week?: StudyWeek;
  unsure: string[];
}
export type Went = "good" | "shaky" | "lost" | "off";
export interface TopicAnswer {
  id: string;
  topic: string;
  date: string;
  /** "" while it is still a question. */
  answer: Went | "";
  at: number;
}
export interface RevisionBlock {
  date: string;
  start: string;
  end: string;
  topic: string;
  why: string;
}
/** The evening question: `askAt` in minutes since midnight. */
export interface EveningChoice {
  on: boolean;
  askAt: number;
}
export interface Study {
  days: StudyDay[];
  answers: TopicAnswer[];
  evening: EveningChoice;
}

const KEY = "jarvis.android.study.v1";
const kv = makeKV();
/** GUESS: after dinner, before the next day is on one's mind. */
const EVENING: EveningChoice = { on: true, askAt: 20 * 60 };

export function loadStudy(): Study {
  const s = readJson<Partial<Study>>(kv, KEY, {});
  return {
    days: Array.isArray(s.days) ? s.days : [],
    answers: Array.isArray(s.answers) ? s.answers : [],
    evening: { ...EVENING, ...s.evening },
  };
}

const listeners = new Set<() => void>();
export function onStudyChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** False when the phone's storage is full: nothing changed then. */
function save(change: Partial<Study>): boolean {
  if (!writeJson(kv, KEY, { ...loadStudy(), ...change })) return false;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* the write already happened */
    }
  }
  return true;
}

export const hasTimetable = (): boolean => loadStudy().days.length > 0;
/** A timetable was ever kept: after it is removed the phone still has to be told. */
export const everStudied = (): boolean => kv.get(KEY) !== null;

function clock(now = new Date()) {
  return { today: localISODate(now), minutes: now.getHours() * 60 + now.getMinutes() };
}

/** The week on a sheet (pdfText.ts gives the words), for the user to look over. */
export const readSheet = (boxes: TextBox[]): SheetReading =>
  coreCall("study.read_sheet", boxes, localISODate());

/** A week the user looked over: kept, and its lectures and tests put into the agenda in
 *  place of what an earlier sheet said about those days. `added` counts from today on. */
export function keepWeek(week: StudyWeek): { ok: boolean; added: number; replaced: number } {
  const { today } = clock();
  const days = coreCall<StudyDay[]>("study.keep_week", loadStudy().days, week, today);
  if (!save({ days })) return { ok: false, added: 0, replaced: 0 };
  let counts = { added: 0, replaced: 0 };
  const ok = changeAgenda((agenda) => {
    const { data, ...rest } = coreCall<{
      data: Record<string, ScheduleItem[]>;
      added: number;
      replaced: number;
    }>("study.agenda_with", agenda, week, today);
    counts = rest;
    return data;
  });
  return ok ? { ok, ...counts } : { ok, added: 0, replaced: 0 };
}

/** Takes the timetable and its lectures from today on away. The answers stay unless `all`. */
export function forgetTimetable(all = false): void {
  save({ days: [], ...(all ? { answers: [] } : {}) });
  changeAgenda((agenda) => coreCall("study.agenda_without", agenda, localISODate()));
}

/** What the timetable says, for the `class_timetable` tool. */
export function tellTimetable(ask: { about: string; day: string; who: string }): ToolResult {
  const { days, answers } = loadStudy();
  return coreCall(
    "study.tell",
    days,
    answers,
    { about: ask.about, date: dateOfDay(ask.day), who: ask.who },
    clock(),
  );
}

export const nextTest = (days: StudyDay[]) =>
  coreCall<{ date: string; days: number; class: StudyClass } | null>(
    "study.next_test",
    days,
    clock(),
  );

/** Lectures of the last days nobody has said anything about. */
export const unanswered = (s: Study) =>
  coreCall<TopicAnswer[]>("study.unanswered", s.days, s.answers, clock());

/** Topics whose newest answer is shaky or lost. */
export const weakTopics = (s: Study) => coreCall<TopicAnswer[]>("study.weak", s.answers);

/** Answers, the newest per question kept. False when the phone's storage is full. */
export const keepAnswers = (more: TopicAnswer[]): boolean =>
  save({
    answers: coreCall<TopicAnswer[]>("study.keep_answers", loadStudy().answers, more),
  });

export const keepEvening = (evening: EveningChoice): boolean => save({ evening });

export const suggestRevision = (s: Study) =>
  coreCall<RevisionBlock[]>("study.suggest", s.days, s.answers, readAgenda(), clock());

/** Revision the user said yes to. False when the phone's storage is full. */
export function addRevision(blocks: RevisionBlock[]): boolean {
  return changeAgenda((agenda) => coreCall("study.agenda_with_blocks", agenda, blocks));
}
