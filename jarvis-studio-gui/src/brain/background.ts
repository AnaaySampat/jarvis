/**
 * What the phone answered by itself while JARVIS was closed (BackgroundTurn.kt,
 * MASTERPLAN idea 1), brought into the app when it wakes: each turn shows in the chat
 * as it happened, a reminder it set gets its agenda row, and a routine it ran counts as
 * that day's run. The phone did the work; nothing here runs anything again.
 */

import type { BackgroundTurnRecord } from "./platform";
import { dayName } from "./schedule/weekdays";

const SOURCE_WORDS: Record<string, string> = {
  whatsapp: "💬 WhatsApp",
  telegram: "✈️ Telegram",
};

/** The request as the chat shows it. */
export function backgroundDisplay(t: BackgroundTurnRecord): string {
  if (t.source === "routine") return `⏰ Routine ${t.sender} ran with JARVIS closed`;
  const from = SOURCE_WORDS[t.source] ?? "Message";
  return `${from} from ${t.sender}: ${t.request}`;
}

/** The answer as the chat shows it: what was sent, said to be from the phone. */
export function backgroundReply(t: BackgroundTurnRecord): string {
  const note =
    t.source === "routine"
      ? "(The phone ran this while JARVIS was closed.)"
      : "(The phone answered this while JARVIS was closed.)";
  return `${t.reply}\n\n${note}`;
}

/** The agenda's name for a local "YYYY-MM-DD" date: today, tomorrow, or a weekday within
 *  the coming week; null outside it (the agenda files items by weekday). */
export function agendaDayFor(date: string, now: Date): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const at = new Date(+m[1]!, +m[2]! - 1, +m[3]!);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((at.getTime() - midnight.getTime()) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return days > 1 && days < 7 ? dayName(at.getDay()) : null;
}

/** Only well-formed records: the native store is trusted, but a bad row is dropped, not
 *  shown half-read. */
export function cleanTurns(raw: unknown): BackgroundTurnRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (t): t is BackgroundTurnRecord =>
      !!t &&
      typeof t === "object" &&
      typeof t.source === "string" &&
      typeof t.sender === "string" &&
      typeof t.request === "string" &&
      typeof t.reply === "string" &&
      t.reply.trim() !== "" &&
      Array.isArray(t.reminders),
  );
}

export interface BackgroundDeps {
  /** Show one turn in the chat. */
  show: (display: string, request: string, reply: string) => Promise<void>;
  /** Add an agenda row; returns whether it was added. */
  addAgenda: (day: string, time: string, task: string) => boolean;
  /** Count a routine's run on that local date. */
  markRoutine: (name: string, date: string) => Promise<void>;
  now?: () => Date;
}

/** Bring the taken turns in. Returns how many were shown. */
export async function applyBackgroundTurns(
  turns: BackgroundTurnRecord[],
  deps: BackgroundDeps,
): Promise<number> {
  const now = deps.now?.() ?? new Date();
  let shown = 0;
  for (const t of cleanTurns(turns)) {
    for (const r of t.reminders) {
      const day = agendaDayFor(r.date, now);
      if (day && /^\d{2}:\d{2}$/.test(r.time) && r.text) {
        deps.addAgenda(day, r.time, `Reminder: ${r.text}`);
      }
    }
    if (t.source === "routine" && t.date) await deps.markRoutine(t.sender, t.date);
    await deps.show(backgroundDisplay(t), t.request, backgroundReply(t));
    shown++;
  }
  return shown;
}
