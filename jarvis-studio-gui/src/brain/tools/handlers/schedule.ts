/**
 * Handlers for everything time-based: the agenda (mirrored to the system calendar),
 * the phone's real Clock (alarms/timers), reminders, and routines.
 */

import { agendaStartMillis, attachCalendarReceipt, runSchedule } from "../../schedule/store";
import { parseReminderDetail } from "../../schedule/reminderTime";
import { addIntent, cancelIntent, describeIntents, type IntentEvent } from "../../schedule/intents";
import {
  addRoutine,
  claimRoutine,
  describeRoutines,
  removeRoutine,
  timedRoutineNote,
} from "../../schedule/routines";
import { agentResult } from "../../results";
import type { ToolResult } from "../../types";
import type { Handler } from "./shared";

// ── Schedule / agenda (local store, mirrored to the system calendar) ──
// The local store stays the source of truth — the HUD panel reads it and it
// works with no permissions. The calendar mirror is best-effort on top, so an
// agenda add still succeeds (and says so honestly) when the calendar refuses.
export const schedule: Handler = async (spec, deps) => {
  const { platform } = deps;
  const payload = { ...(spec as Record<string, unknown>) };
  const action = String(payload.do ?? payload.action ?? "get").toLowerCase();
  const mirroring = deps.config.calendarSync !== false;

  if (mirroring && (action === "add" || action === "set" || action === "create")) {
    const startMillis = agendaStartMillis(
      String(payload.day ?? "today"),
      String(payload.time ?? ""),
    );
    if (startMillis) {
      const ev = await platform.calendar.add(String(payload.task ?? ""), startMillis);
      if (ev.ok && ev.eventId) payload.calendarEventId = ev.eventId;
      const r = runSchedule(payload);
      if (ev.nativeOutcomeId) {
        const reference = ev.nativeOutcomeId;
        return {
          ok: false,
          error: "native_outcome_unknown",
          nativeOutcomeId: reference,
          summary: `${r.summary} The calendar write is unconfirmed; it may still complete.`,
          data: { completed: r.ok ? [r.summary] : [], remaining: ["Confirm the calendar write"] },
          reconcileOutcome: async () => {
            const actual = await platform.reconcileOutcome!(reference);
            const eventId = "eventId" in actual ? Number(actual.eventId) : 0;
            if (
              actual.ok &&
              r.item &&
              attachCalendarReceipt(String(payload.day ?? "today"), r.item, eventId)
            )
              return { ok: true, summary: `${r.summary} It's in your calendar too.` };
            return {
              ok: false,
              error: "native_outcome_unknown",
              nativeOutcomeId: reference,
              summary: `${r.summary} (${actual.summary}) The calendar link still needs confirmation.`,
            };
          },
        };
      }
      return {
        ok: r.ok,
        summary:
          ev.ok && ev.eventId
            ? `${r.summary} It's in your calendar too.`
            : `${r.summary} (${ev.summary})`,
      };
    }
  }

  const r = runSchedule(payload);
  if (mirroring && (action === "remove" || action === "delete") && r.item?.calendarEventId) {
    const removed = await platform.calendar.remove(r.item.calendarEventId);
    if (removed.nativeOutcomeId) {
      const reference = removed.nativeOutcomeId;
      return {
        ok: false,
        error: "native_outcome_unknown",
        nativeOutcomeId: reference,
        summary: `${r.summary} The calendar deletion is unconfirmed.`,
        reconcileOutcome: async () => {
          const actual = await platform.reconcileOutcome!(reference);
          return { ...actual, summary: `${r.summary} (${actual.summary})` };
        },
      };
    }
  }
  return { ok: r.ok, summary: r.summary };
};

// ── Clock: alarms and timers, set in the phone's REAL Clock app ─────────────
export const clock: Handler = (spec, { platform }) => {
  const action = String(spec.do ?? "")
    .trim()
    .toLowerCase();
  const label = String(spec.label ?? "").trim();
  if (action === "timer") {
    const seconds = Number(spec.seconds ?? 0);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return { ok: false, summary: "How long should that timer run, sir?" };
    }
    return platform.clock.setTimer(Math.round(seconds), label);
  }
  if (action === "alarm") {
    const hour = Number(spec.hour ?? -1);
    const minute = Number(spec.minute ?? 0);
    if (
      !Number.isInteger(hour) ||
      hour < 0 ||
      hour > 23 ||
      !Number.isInteger(minute) ||
      minute < 0 ||
      minute > 59
    ) {
      return { ok: false, summary: "What time should I set that alarm for, sir?" };
    }
    return platform.clock.setAlarm(hour, minute, label, String(spec.days ?? ""));
  }
  if (action === "show_alarms") return platform.clock.showAlarms();
  if (action === "show_timers") return platform.clock.showTimers();
  if (action === "dismiss_timer") return platform.clock.dismissTimer();
  return { ok: false, summary: `I don't know the clock action '${action}'.` };
};

// ── Reminders — a real Clock alarm, plus an entry on the agenda ─────────────
// Not an in-app notification: a reminder the user can't see or edit in their
// Clock, and that dies on reboot, is worse than no reminder. The Clock owns
// every time-based thing JARVIS sets.
export const reminder: Handler = async (spec, { platform }) => {
  const text = String(spec.text ?? "").trim();
  const when = String(spec.when ?? "").trim();
  if (!text) return { ok: false, summary: "What should I remind you about?" };
  const now = new Date();
  const parsed = parseReminderDetail(when, now);
  // Store the RESOLVED clock time on the agenda, not the raw phrase — "in 2
  // minutes" left verbatim is meaningless once that moment has passed, and the
  // Agenda panel sorts/compares this field as an HH:MM clock time anyway.
  const at = parsed ? new Date(parsed.atMillis) : null;
  const hhmm = at ? at.toTimeString().slice(0, 5) : when;
  if (parsed && at && !parsed.alarmRings) return laterDayReminder(text, at, hhmm, now);
  const agenda = runSchedule({
    do: "add",
    day: at ? (agendaDay(at, now) ?? "today") : "today",
    time: hhmm,
    task: `Reminder: ${text}`,
  });
  if (!parsed || !at) {
    // Couldn't resolve a concrete time — still on the agenda, but honest that
    // nothing will actually go off.
    return {
      ok: false,
      error: "unverified_reminder",
      data: {
        completed: agenda.ok ? [agenda.summary] : [],
        remaining: ["Set a reminder at a valid time"],
      },
      summary: `${agenda.summary} I couldn't work out exactly when though, so nothing will go off — check the agenda.`,
    };
  }
  // A countdown is a TIMER, a time of day is an ALARM. Forcing "in 30 seconds"
  // through an alarm drops the seconds and lands on a minute that has already
  // started, which the Clock then schedules for tomorrow.
  const fired = parsed.relative
    ? await platform.clock.setTimer(parsed.seconds, text)
    : await platform.clock.setAlarm(at.getHours(), at.getMinutes(), text);
  const kind = parsed.relative ? "timer" : "clock alarm";
  if (fired.nativeOutcomeId) {
    const reference = fired.nativeOutcomeId;
    return {
      ok: false,
      error: "native_outcome_unknown",
      nativeOutcomeId: reference,
      summary: `${agenda.summary} (${fired.summary})`,
      data: { completed: agenda.ok ? [agenda.summary] : [], remaining: [`Confirm the ${kind}`] },
      reconcileOutcome: async () => {
        const actual = await platform.reconcileOutcome!(reference);
        const checked = agentResult(actual, "", "clock");
        return {
          ...actual,
          ok: agenda.ok && checked.ok,
          error: checked.ok ? undefined : "native_outcome_unknown",
          summary: `${agenda.summary} (${checked.summary})`,
        };
      },
    };
  }
  const clockVerified = fired.ok && fired.verification?.status !== "unverified";
  return clockVerified
    ? { ok: agenda.ok, summary: `${agenda.summary} I've set a ${kind} for it too.` }
    : {
        ok: false,
        error: "unverified_reminder",
        summary: `${agenda.summary} (${fired.summary})`,
        data: { completed: agenda.ok ? [agenda.summary] : [], remaining: [`Confirm the ${kind}`] },
      };
};

/** The agenda's name for `at`'s day: today, tomorrow, or the weekday within the coming
 *  week (the agenda files items by weekday, so nothing further off fits). */
function agendaDay(at: Date, now: Date): string | null {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return days > 1 && days < 7 ? WEEKDAY_NAMES[at.getDay()]! : null;
}

const WEEKDAY_NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

/**
 * A reminder for a later day than the next time its clock time comes round ("tomorrow
 * at 9" said at 8, "Friday at 5pm"). The Clock app's alarm intent takes only an hour
 * and minute and rings at the next one, so setting it would ring on the wrong day: the
 * old behaviour, which said "set" while the alarm went off today. It goes on the
 * agenda for that day when the agenda can hold it, and the result says nothing will
 * ring.
 */
function laterDayReminder(text: string, at: Date, hhmm: string, now: Date): ToolResult {
  const day = agendaDay(at, now);
  const agenda = day
    ? runSchedule({ do: "add", day, time: hhmm, task: `Reminder: ${text}` })
    : null;
  const label = `${at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} at ${hhmm}`;
  const noted = agenda?.ok ? `${agenda.summary} ` : "";
  return {
    ok: false,
    error: "unverified_reminder",
    summary:
      `${noted}I haven't set a Clock alarm for it: an alarm only takes a time of day and ` +
      `would ring at the next ${hhmm}, not on ${label}. Nothing will ring for this reminder.`,
    data: {
      completed: agenda?.ok ? [agenda.summary] : [],
      remaining: [`Set an alarm for ${label}`],
    },
  };
}

// ── Routines — saved steps, run as an ordinary brain turn (see schedule/routines.ts).
// "run" doesn't execute anything here: it returns the steps for the model to carry
// out through the normal tools, so each one still reports its own real result. ──
export const routine: Handler = async (spec) => {
  switch (String(spec.do ?? "list").toLowerCase()) {
    case "add": {
      const res = addRoutine({
        name: String(spec.name ?? ""),
        prompt: String(spec.prompt ?? ""),
        time: String(spec.time ?? ""),
        days: String(spec.days ?? ""),
      });
      // When it'll run comes from the native scheduler's real reply, not a promise.
      return res.ok && res.routine?.time
        ? { ...res, summary: `${res.summary} ${await timedRoutineNote(res.routine)}` }
        : res;
    }
    case "remove":
      return removeRoutine(String(spec.match ?? spec.name ?? ""));
    case "run":
      return claimRoutine(String(spec.match ?? spec.name ?? ""));
    default:
      return describeRoutines();
  }
};

// ── Standing reminders — wait for an event, not a time (see schedule/intents.ts). The
// reply is the store's own: whether it was saved, and whether it can fire here. ──
export const intent: Handler = async (spec) => {
  switch (String(spec.do ?? "list").toLowerCase()) {
    case "add":
      // Typed as the tool declares them (the validator held the call to that).
      return addIntent({
        remind: String(spec.remind ?? ""),
        when: (spec.when ?? undefined) as IntentEvent | undefined,
        from: String(spec.from ?? ""),
        about: Array.isArray(spec.about) ? spec.about.map(String) : [],
        routine: String(spec.routine ?? ""),
        times: typeof spec.times === "number" ? spec.times : undefined,
      });
    case "cancel":
      return cancelIntent(String(spec.match ?? ""), spec.all === true);
    default:
      return describeIntents();
  }
};
