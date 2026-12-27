/* A PDF read as a class timetable, on the phone: for the Share sheet, the Timetable page and a
 * PDF sent in chat (pages/today/ReadTimetable.jsx shows what was read). */

import { PDF_CAP } from "../attachments";
import { coreCall } from "../core";
import { pdfText } from "./pdfText";
import { readSheet, type StudyWeek } from "./store";

export interface TimetableReading {
  week?: StudyWeek;
  unsure?: string[];
  /** Why there is no week. */
  problem?: string;
}

export async function readTimetable(file: File): Promise<TimetableReading> {
  if (file.size > PDF_CAP) return { problem: "too_big" };
  const read = await pdfText(new Uint8Array(await file.arrayBuffer()));
  if (!read.ok) return { problem: read.problem };
  const sheet = readSheet(read.boxes);
  return sheet.ok ? { week: sheet.week, unsure: sheet.unsure } : { problem: sheet.problem };
}

/** A timetable sent in chat with nothing asked of it ("This is my next week's schedule"): it
 *  is looked over and kept like a shared one, not told to a model that can't keep it. */
export async function handsOverTimetable(file: File, words = ""): Promise<boolean> {
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") return false;
  if (!coreCall<boolean>("study.hands_over", words)) return false;
  return readTimetable(file).then(
    (r) => Boolean(r.week),
    () => false,
  );
}
