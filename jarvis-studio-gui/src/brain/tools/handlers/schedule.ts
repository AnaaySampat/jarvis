/**
 * Handlers for everything time-based: the agenda (mirrored to the system calendar),
 * the phone's real Clock (alarms/timers), reminders, and routines.
 */

import {
  agendaStartMillis,
  attachCalendarReceipt,
  runSchedule,
  type ScheduleItem,
} from "../../schedule/store";
import { resolveReminderWhen } from "../../schedule/reminderTime";
import { dayName } from "../../schedule/weekdays";
import { addIntent, cancelIntent, describeIntents, type IntentEvent } from "../../schedule/intents";
import {
  checkMissionNow,
  createMission,
  deleteMission,
  describeMissions,
  previewMission,
  stopMission,
  type MissionInput,
} from "../../schedule/missions";
import {
  addRoutine,
  claimRoutine,
  daysSpec,
  describeRoutines,
  removeRoutine,
  timedRoutineNote,
} from "../../schedule/routines";
import { agentResult } from "../../results";
import { tellTimetable } from "../../study/store";
import type { Platform } from "../../platform";
import type { ToolResult } from "../../types";
import type { Handler } from "./shared";

// ── Schedule / agenda (local store, mirrored to the system calendar) ──
// The local store stays the source of truth — the HUD panel reads it and it
// works with no permissions. The calendar mirror is best-effort on top, so an
// agenda add still succeeds (and says so honestly) when the calendar refuses.
export const schedule: Handler = async (spec, deps) => {
  const { platform } = deps;
  const payload = { ...(spec as Record<string, unknown>) };
  const action = String(payload.do ?? "get");
  const mirroring = deps.config.calendarSync !== false;

  if (mirroring && action === "add") {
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
  // A later-day reminder's notification goes with its agenda row.
  const reminder = action === "remove" && r.ok && r.item ? laterReminderId(r.item) : null;
  const cancelled = reminder ? await platform.clock.cancelReminder(reminder) : false;
  const summary = cancelled
    ? `${r.summary} Its reminder notification is cancelled too.`
    : r.summary;
  if (mirroring && action === "remove" && r.item?.calendarEventId) {
    const removed = await platform.calendar.remove(r.item.calendarEventId);
    if (removed.nativeOutcomeId) {
      const reference = removed.nativeOutcomeId;
      return {
        ok: false,
        error: "native_outcome_unknown",
        nativeOutcomeId: reference,
        summary: `${summary} The calendar deletion is unconfirmed.`,
        reconcileOutcome: async () => {
          const actual = await platform.reconcileOutcome!(reference);
          return { ...actual, summary: `${summary} (${actual.summary})` };
        },
      };
    }
  }
  return { ok: r.ok, summary };
};

/** The class timetable: only read here; Today ▸ Timetable adds and forgets one. */
export const timetable: Handler = (spec) =>
  tellTimetable({
    about: String(spec.about ?? "day"),
    day: String(spec.day ?? "today"),
    who: String(spec.who ?? ""),
  });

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
    return platform.clock.setAlarm(hour, minute, label, daysSpec(dayCodes(spec.days)));
  }
  if (action === "show_alarms") return platform.clock.showAlarms();
  if (action === "show_timers") return platform.clock.showTimers();
  if (action === "dismiss_timer") return platform.clock.dismissTimer();
  return { ok: false, summary: `I don't know the clock action '${action}'.` };
};

/** A spec's `days` list (weekday codes); anything else is no days. */
function dayCodes(days: unknown): string[] {
  return Array.isArray(days) ? days.filter((d): d is string => typeof d === "string") : [];
}

// ── Reminders — a real Clock alarm, plus an entry on the agenda ─────────────
// Not an in-app notification: a reminder the user can't see or edit in their
// Clock, and that dies on reboot, is worse than no reminder. The Clock owns
// every time-based thing JARVIS sets that it can hold. The one thing it can't is a
// time on a later day (its alarm intent takes only HH:MM): those get JARVIS's own
// exact alarm (ReminderAlarms.kt, re-armed after a reboot), still on the agenda, and
// removing the agenda row cancels it.
export const reminder: Handler = async (spec, { platform }) => {
  // Automations ▸ a reminder ▸ Cancel it: a later-day reminder by its native id.
  if (String(spec.do ?? "") === "cancel")
    return cancelLaterReminder(platform, String(spec.id ?? ""));
  const text = String(spec.text ?? "").trim();
  if (!text) return { ok: false, summary: "What should I remind you about?" };
  const now = new Date();
  const parsed = resolveReminderWhen(
    { in_seconds: spec.in_seconds, time: spec.time, date: spec.date },
    now,
  );
  // Nothing is filed or set for a moment that can't be had: the tool's checks refuse a
  // missing or malformed time before this runs, so these are a date already gone or a
  // spec from somewhere that skipped them.
  if (parsed === "past") return { ok: false, summary: "That time has already passed." };
  if (parsed === "missing")
    return { ok: false, summary: "When should I remind you? I need a countdown or a time." };
  // The agenda holds the RESOLVED clock time: it sorts and compares this field as HH:MM.
  const at = new Date(parsed.atMillis);
  const hhmm = at.toTimeString().slice(0, 5);
  if (!parsed.alarmRings) return laterDayReminder(platform, text, at, hhmm, now);
  const agenda = runSchedule({
    do: "add",
    day: agendaDay(at, now) ?? "today",
    time: hhmm,
    task: `${REMINDER_PREFIX}${text}`,
  });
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
  return days > 1 && days < 7 ? dayName(at.getDay()) : null;
}

const REMINDER_PREFIX = "Reminder: ";

/** A later-day reminder's native id: its moment and its text, so the agenda row it
 *  sits on (date, time, task) is all it takes to find it again. */
function reminderId(atMillis: number, text: string): string {
  return `${atMillis}|${text}`;
}

/** Cancel a later-day reminder by its native id (moment|text), and take its agenda row
 *  off when the agenda holds it. Done only on the phone's own word that one was dropped. */
async function cancelLaterReminder(platform: Platform, id: string): Promise<ToolResult> {
  const m = /^(\d+)\|([\s\S]+)$/.exec(id);
  if (!m) return { ok: false, summary: "That isn't a reminder JARVIS set." };
  const text = m[2];
  if (!(await platform.clock.cancelReminder(id)))
    return { ok: false, summary: `The reminder “${text}” had already rung or was cancelled.` };
  const day = agendaDay(new Date(Number(m[1])), new Date());
  const row = day ? runSchedule({ do: "remove", day, match: `${REMINDER_PREFIX}${text}` }) : null;
  return {
    ok: true,
    summary: `Cancelled the reminder “${text}”.${row?.ok ? " It's off the agenda too." : ""}`,
  };
}

/** The later-day reminder an agenda row stands for, when it is a reminder row with a
 *  date and a clock time (a same-day one is a Clock alarm and has no native twin, so
 *  cancelling its id is a no-op). The moment is local time, as it was set. */
function laterReminderId(item: ScheduleItem): string | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(item.date ?? "");
  const time = /^(\d{2}):(\d{2})$/.exec(item.time);
  if (!item.task.startsWith(REMINDER_PREFIX) || !date || !time) return null;
  const at = new Date(+date[1], +date[2] - 1, +date[3], +time[1], +time[2], 0, 0);
  return reminderId(at.getTime(), item.task.slice(REMINDER_PREFIX.length));
}

/**
 * A reminder for a later day than the next time its clock time comes round ("tomorrow
 * at 9" said at 8, "Friday at 5pm", "25 December"). The Clock app's alarm intent takes
 * only an hour and minute and rings at the next one, so setting it would ring on the
 * wrong day. JARVIS's own exact alarm posts a notification at the moment instead
 * (ReminderAlarms.kt), and the reminder goes on the agenda for that day when the agenda
 * can hold it (the coming week). Success only when the phone says the notification can
 * show; otherwise the result says nothing will ring.
 */
async function laterDayReminder(
  platform: Platform,
  text: string,
  at: Date,
  hhmm: string,
  now: Date,
): Promise<ToolResult> {
  const day = agendaDay(at, now);
  const label = `${at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} at ${hhmm}`;
  const set = await platform.clock.remindAt(reminderId(at.getTime(), text), text, at.getTime());
  const agenda = day
    ? runSchedule({ do: "add", day, time: hhmm, task: `${REMINDER_PREFIX}${text}` })
    : null;
  const noted = agenda?.ok ? `${agenda.summary} ` : "";
  const completed = agenda?.ok ? [agenda.summary] : [];
  if (set.ok && set.notifications) {
    const late = set.exact ? "" : " Android may deliver it a few minutes late.";
    const offAgenda = day ? "" : " It's too far off for the agenda, which covers the coming week.";
    return {
      ok: agenda?.ok ?? true,
      summary: `${noted}I'll notify you on ${label}.${late}${offAgenda}`,
    };
  }
  const why = set.ok
    ? "JARVIS's notifications are turned off, so it couldn't show"
    : `I couldn't schedule a notification for it (${set.summary})`;
  return {
    ok: false,
    error: "unverified_reminder",
    summary:
      `${noted}${why}, and a Clock alarm only takes a time of day, so it would ring at the ` +
      `next ${hhmm}, not on ${label}. Nothing will ring for this reminder.`,
    data: {
      completed,
      remaining: [set.ok ? "Turn on notifications for JARVIS" : `Set a reminder for ${label}`],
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
        days: dayCodes(spec.days),
        at_home: spec.at_home === true,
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

// ── Missions (read-only goals checked once a day on the phone; schedule/missions.ts) ──
// `preview` is `add` before the user's yes (the tool lowers it so); the request's STOP
// signal is its identity, so a yes has to come in a later request. `delete` and `check`
// are the Missions card's buttons, by id; the model's tool offers add/list/stop.
export const mission: Handler = async (spec, deps) => {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  // Typed as the tool declares them (the validator held the call to that).
  const input: MissionInput = {
    objective: str(spec.objective),
    success: str(spec.success),
    time: str(spec.time),
    days: strs(spec.days),
    app: str(spec.app),
    from: str(spec.from),
    keywords: strs(spec.keywords),
    calendar: spec.calendar === true,
    until: str(spec.until),
  };
  const match = str(spec.match);
  switch (String(spec.do ?? "list").toLowerCase()) {
    case "preview":
      return previewMission(input, deps.signal);
    case "add":
      return createMission(input, deps.signal);
    case "stop":
      return stopMission(match);
    case "delete":
      return deleteMission(match);
    case "check":
      return checkMissionNow(match);
    default:
      return describeMissions();
  }
};
