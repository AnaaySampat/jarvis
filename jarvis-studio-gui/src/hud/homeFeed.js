/* What the phone home says, worked out from what the app already knows: the next hours, the
   two or three sentences, what waits for the user and the running task. Only plain functions
   of what they are handed, clock included; useHomeFeed.js reads the sources. Everything here
   ends up on screen as JARVIS's own word, so a thing that isn't known is left out, never
   guessed. */

import { coreCall } from "../brain/core";
import { agendaStartMillis, localISODate, normaliseTime } from "../brain/schedule/store";
import { routineAlarms } from "../brain/schedule/routines";
import { dayName } from "../brain/schedule/weekdays";
import { greeting, weatherLine } from "./homeData";
import { timeLeft } from "./useWaiting";

/** The ring round the orb is a clock face: it holds twelve hours. */
export const AHEAD_MS = 12 * 60 * 60_000;
/** Refreshed every quarter hour while JARVIS is open; older than this it isn't "now". */
export const WEATHER_OLD_MS = 90 * 60_000;
/** A sentence is set large: longer than this and it takes over the screen. */
const LINE_MAX = 60;
const STEP_MAX = 90;

// ── The user's own words ─────────────────────────────────────────────────────

/** On one line, without direction marks that would turn the rest of the sentence round. */
const oneLine = (s) =>
  String(s ?? "")
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** What a reader counts as letters: an emoji or an accented letter is never cut in half. */
function letters(s) {
  if (typeof Intl.Segmenter !== "function") return Array.from(s);
  return Array.from(new Intl.Segmenter().segment(s), (g) => g.segment);
}

/** At most `max` letters, cut at a space when there is one near the end. */
export function clip(s, max) {
  const all = letters(s);
  if (all.length <= max) return s;
  const cut = all.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > cut.length * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The words as they were typed, closing the sentence: they get a full stop only when they
 *  don't end themselves, and right-to-left words keep to their own side of the line. */
function quoteEnd(s) {
  const own = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(s) ? `\u2068${s}\u2069` : s;
  return /[.!?…。!?؟۔।]$|\p{Extended_Pictographic}\uFE0F?$/u.test(s) ? own : `${own}.`;
}

/** "18:00" or "6:00", as the phone writes it. Without AM or PM: inside twelve hours only
 *  one 6:00 is coming. `full` keeps it, for a time further off. */
export function clockTime(at, locale, full = false) {
  const parts = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).formatToParts(at);
  return parts
    .filter((p) => full || p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim();
}

// ── What is coming ───────────────────────────────────────────────────────────

/** JARVIS's own prefix on the agenda row of a reminder (tools/handlers/schedule.ts). */
const taskWords = (task) => oneLine(task).replace(/^Reminder: /, "");

/** `hour`:`minute` on the day `offset` days after `now`, by the wall clock (Date's own
 *  rules when the clocks change). */
function onDay(now, offset, hour, minute) {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, hour, minute).getTime();
}

/** An agenda row's time as [hour, minute], or null for one that isn't on a clock ("after
 *  lunch", "25:00"), by the core's own check. */
const clockOf = (it) =>
  coreCall("schedule.agenda_time_parts", normaliseTime(String(it?.time ?? "")));

/** Today and tomorrow: all that twelve hours, or the rest of today, can reach. */
const DAYS = [0, 1];

function agendaEvents(agenda, now) {
  return Object.entries(agenda ?? {}).flatMap(([day, items]) =>
    (Array.isArray(items) ? items : []).flatMap((it) => {
      const time = clockOf(it);
      if (!time) return []; // no place on the ring; untimedToday has it
      // The date it is for; a row from before there were dates means its next weekday.
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(it.date ?? "");
      const at = date
        ? new Date(+date[1], date[2] - 1, +date[3], ...time).getTime()
        : agendaStartMillis(day, normaliseTime(it.time), new Date(now));
      return at ? [{ at, label: taskWords(it.task), source: "agenda" }] : [];
    }),
  );
}

/** The timed routines this phone starts (the PC's are the PC's), on the days the core says
 *  they are due: their weekdays, and not again on a day they already ran. */
function routineEvents(routines, now) {
  return (routines ?? []).flatMap((r) => {
    const [alarm] = routineAlarms([r]);
    if (!alarm || !Number.isInteger(alarm.hour) || !Number.isInteger(alarm.minute)) return [];
    return DAYS.flatMap((offset) => {
      const at = onDay(now, offset, alarm.hour, alarm.minute);
      const today = localISODate(new Date(onDay(now, offset, 12, 0)));
      const clock = {
        today,
        yesterday: localISODate(new Date(onDay(now, offset - 1, 12, 0))),
        minutes: alarm.hour * 60 + alarm.minute,
        day: new Date(onDay(now, offset, 12, 0)).getDay(),
        now: at,
      };
      return coreCall("schedule.routine_due_day", r, clock, 1) === today
        ? [{ at, label: oneLine(r.name), source: "routine", saved: r.updatedAt }]
        : [];
    });
  });
}

/** Each running mission's daily check, by the rule the phone itself starts one with. */
function missionEvents(missions, now) {
  return (missions ?? []).flatMap((m) => {
    const time = /^(\d{1,2}):(\d{2})$/.exec(m?.time ?? "");
    if (!time) return [];
    return DAYS.flatMap((offset) => {
      const at = onDay(now, offset, +time[1], +time[2]);
      const noon = new Date(onDay(now, offset, 12, 0));
      const facts = {
        today: localISODate(noon),
        getDay: noon.getDay(),
        lateMs: 0,
        manual: false,
        now: at,
      };
      try {
        const { run } = coreCall("schedule.mission_tick", m, facts);
        return run ? [{ at, label: oneLine(m.objective), source: "mission" }] : [];
      } catch {
        return []; // a row the core can't read: the phone won't start it either
      }
    });
  });
}

const reminderEvents = (reminders) =>
  (reminders ?? []).map((r) => ({
    at: r.at,
    label: oneLine(r.text),
    source: "reminder",
    id: r.id,
  }));

/** Timers started in an Activity. "Activity" is what it calls one with no step. */
const timerEvents = (timers) =>
  (timers ?? [])
    .filter((t) => t.state === "running")
    .map((t) => ({
      at: t.deadline,
      label: t.label === "Activity" ? "Activity timer" : oneLine(t.label),
      source: "timer",
    }));

/** Everything with a time after `now` and up to `until`, soonest first. The same words at
 *  the same minute are one thing, wherever they were kept (a later-day reminder is on the
 *  agenda too). */
function comingUp(sources, now, until) {
  const seen = new Set();
  return [
    ...reminderEvents(sources.reminders),
    ...agendaEvents(sources.agenda, now),
    ...routineEvents(sources.routines, now),
    ...missionEvents(sources.missions, now),
    ...timerEvents(sources.timers),
  ]
    .filter((e) => Number.isFinite(e.at) && e.at > now && e.at <= until && e.label)
    .sort((a, b) => a.at - b.at)
    .filter((e) => {
      const key = `${Math.floor(e.at / 60_000)}|${e.label.normalize("NFKC").toLowerCase()}`;
      return !seen.has(key) && seen.add(key);
    });
}

/** The next twelve hours, for the ring. */
export function homeEvents(sources, now, locale) {
  return comingUp(sources, now, now + AHEAD_MS).map(({ at, label, source }) => ({
    at,
    label,
    source,
    time: clockTime(at, locale),
  }));
}

/** Today's agenda rows with no time on a clock, in the order they were added. One that says
 *  when in words keeps them: "Gym, after lunch". */
export function untimedToday(agenda, now) {
  return untimedRows(agenda, now).map((r) => [r.label, r.when].filter(Boolean).join(", "));
}

/** The same rows whole, with what changing or removing one needs. */
export function untimedRows(agenda, now) {
  const { day, items } = agendaOn(agenda, now, 0);
  return items
    .filter((it) => !clockOf(it))
    .map((it) => ({
      label: taskWords(it.task),
      when: oneLine(it.time),
      source: "agenda",
      item: it,
      day,
    }))
    .filter((r) => r.label);
}

/** The agenda's rows for the day `offset` days after `now`, and the name they are filed under. */
function agendaOn(agenda, now, offset) {
  const noon = new Date(onDay(now, offset, 12, 0));
  const day = dayName(noon.getDay());
  const date = localISODate(noon);
  const rows = Array.isArray(agenda?.[day]) ? agenda[day] : [];
  // A row from before there were dates means its next weekday: today, until the day is over.
  return { day, items: rows.filter((it) => (it.date ? it.date === date : offset === 0)) };
}

// ── A whole day ──────────────────────────────────────────────────────────────

/** The day `offset` days after `now`, midnight to midnight, for the Today page: what is on the
 *  agenda, reminders the phone still holds, routines and missions with how they went.
 *  `[{at, label, source, past, ...}]`, soonest first: `item` and `day` are the agenda
 *  row's own and `id` the reminder's (what changing or cancelling one needs), `rings` an agenda
 *  row that stands for a reminder, `missed` a routine that was due and hasn't run, `note` and
 *  `status` a mission's check. */
export function dayEvents(sources, now, offset = 0) {
  const start = onDay(now, offset, 0, 0);
  const end = onDay(now, offset + 1, 0, 0);
  const date = localISODate(new Date(onDay(now, offset, 12, 0)));
  const agenda = agendaOn(sources.agenda, now, offset);
  const rows = agenda.items.flatMap((it) => {
    const time = clockOf(it);
    if (!time) return [];
    return [
      {
        at: onDay(now, offset, ...time),
        label: taskWords(it.task),
        source: "agenda",
        item: it,
        day: agenda.day,
        rings: /^Reminder: /.test(it.task),
      },
    ];
  });
  // A later-day reminder is on the agenda too: one row, with both ways to take it off.
  for (const r of reminderEvents(sources.reminders)) {
    if (!(r.at >= start && r.at < end)) continue;
    const same = rows.find((e) => sameMoment(e, r));
    if (same) Object.assign(same, { source: "reminder", id: r.id });
    else rows.push(r);
  }
  rows.push(
    ...routineEvents(sources.routines, now)
      .filter((e) => e.at >= start && e.at < end && (e.at > now || !(e.saved > e.at)))
      // The core only calls one due that hasn't run that day.
      .map(({ saved: _, ...e }) => (e.at > now ? e : { ...e, missed: true })),
    ...missionEvents(sources.missions, now).filter(
      (e) => e.at > now && e.at >= start && e.at < end,
    ),
    ...timerEvents(sources.timers).filter((e) => e.at > now && e.at >= start && e.at < end),
  );
  if (offset === 0) rows.push(...ranToday(sources, now, date));
  return rows
    .filter((e) => Number.isFinite(e.at) && e.label)
    .sort((a, b) => a.at - b.at)
    .map((e) => ({ ...e, past: e.at <= now }));
}

/** Routines and missions whose time today has come: what is known of how they went. A routine
 *  only keeps the day it last ran, so its row stands at the time it was due. */
function ranToday({ routines, missions }, now, date) {
  const ran = (routines ?? []).flatMap((r) => {
    const [alarm] = routineAlarms([r]);
    if (!alarm || r.lastRun !== date) return [];
    const at = onDay(now, 0, alarm.hour, alarm.minute);
    // Run by hand before its time: when is not known, so it isn't put anywhere.
    return at <= now ? [{ at, label: oneLine(r.name), source: "routine" }] : [];
  });
  const checked = (missions ?? []).flatMap((m) =>
    (m.log ?? [])
      .filter((e) => localISODate(new Date(e.at)) === date)
      .map((e) => ({
        at: e.at,
        label: oneLine(m.objective),
        source: "mission",
        note: oneLine(e.note || e.report),
        status: e.status,
      })),
  );
  return [...ran, ...checked];
}

const sameMoment = (a, b) =>
  Math.floor(a.at / 60_000) === Math.floor(b.at / 60_000) &&
  a.label.normalize("NFKC").toLowerCase() === b.label.normalize("NFKC").toLowerCase();

/** Reminders for a day after `offset` days from `now`, soonest first. */
export function laterReminders(reminders, now, offset = 1) {
  const from = onDay(now, offset + 1, 0, 0);
  return reminderEvents(reminders)
    .filter((r) => r.at >= from && r.label)
    .sort((a, b) => a.at - b.at);
}

// ── The sentences ────────────────────────────────────────────────────────────

/** The next thing in one sentence. The user's words stand after a colon, whole and as they
 *  typed them: "Next is <task>" or "You're <task>" only reads right for some of them, and
 *  they may be a full sentence, a question or another language. */
function nextLine(sources, now, locale) {
  // The rest of today counts too: the ring stops at twelve hours, a day doesn't.
  const [next] = comingUp(sources, now, Math.max(now + AHEAD_MS, onDay(now, 1, 0, 0) - 1));
  if (next) {
    const start = `Next at ${clockTime(next.at, locale, next.at - now > AHEAD_MS)}: `;
    return start + quoteEnd(clip(next.label, LINE_MAX - start.length));
  }
  const [first, ...rest] = untimedToday(sources.agenda, now);
  if (!first) return "";
  const start = "On your list today: ";
  const more = rest.length ? `, and ${rest.length} more.` : "";
  const words = clip(first, LINE_MAX - start.length - more.length);
  return start + (more ? words.replace(/[.,;]$/, "") + more : quoteEnd(words));
}

/** The weather, unless it is too old to be the weather. A long place name is dropped. */
function weatherNow(weather, age) {
  if (!weather || age > WEATHER_OLD_MS) return "";
  const line = weatherLine(weather);
  return line.length <= LINE_MAX ? line : weatherLine({ ...weather, location: "" });
}

/** What is missing and what works all the same: the phone commands and the time are answered
 *  before a model or a key is asked for (requests/turn.ts, core direct_commands.rs). */
const WITHOUT = {
  nokey: "I need an AI key, except for phone commands and the time.",
  offline: "I'm offline, but I can do phone commands and tell the time.",
};

/** The greeting and up to two sentences. `problem` ("nokey", "offline"): most questions can't
 *  be answered now, which matters more than the weather. `weatherAge`: ms since it was read. */
export function homeLines({ now, weather, weatherAge = 0, sources, problem, locale }) {
  const hello = `${greeting(new Date(now).getHours())}.`;
  const next = nextLine(sources, now, locale);
  if (WITHOUT[problem]) return [hello, WITHOUT[problem], next].filter(Boolean);
  const said = [weatherNow(weather, weatherAge), next].filter(Boolean);
  return [hello, ...(said.length ? said : ["What can I do for you?"])];
}

// ── What waits for the user ──────────────────────────────────────────────────

/** The share of its time a decision has left, from when the phone opened it to when it runs
 *  out (Decisions.kt sends both), or null without them. */
export function shareLeft(d, now) {
  const whole = d.expiresAt - d.createdAt;
  if (!(whole > 0)) return null;
  return Math.min(1, Math.max(0, (d.expiresAt - now) / whole));
}

/** Parked sends, calls and questions, soonest to run out first, then what JARVIS noticed
 *  (`notices`, brain/notice/store.ts), then what setup is missing (that doesn't run out). A
 *  parked one opens as itself: `onOpenWaiting(id)`. `seen` is for the card to call once a notice
 *  is really on screen. */
export function homeNeeds({
  rows = [],
  toFix = [],
  notices,
  now,
  onOpenWaiting,
  onOpenNotices,
  onSeen,
}) {
  const parked = rows
    .filter((d) => d.expiresAt > now)
    .sort((a, b) => a.expiresAt - b.expiresAt)
    .map((d) => ({
      id: d.id,
      kind: "waiting",
      title: oneLine(d.title),
      detail: `${d.kind === "question" ? "Pick one" : "Waiting for your OK"}, ${timeLeft(d, now)}`,
      left: shareLeft(d, now),
      open: () => onOpenWaiting?.(d.id),
    }));
  const noticed = (notices?.card ?? []).map((n) => ({
    id: `notice:${n.key}`,
    kind: "notice",
    title: n.title,
    detail: n.text,
    left: null,
    open: onOpenNotices,
    seen: onSeen && (() => onSeen(n)),
  }));
  if (notices?.quieted?.length)
    noticed.push({
      id: "notice:quieted",
      kind: "notice",
      title: "I stopped telling you about something",
      detail: "You said “Not needed” four times in a row",
      left: null,
      open: onOpenNotices,
    });
  const setup = toFix.map((r) => ({
    id: `setup:${r.label}`,
    kind: "setup",
    // A `problem` is already what JARVIS says above the card: the card is only the way out.
    title: (r.problem && r.why) || r.need || `${r.label}: ${r.value}`,
    detail: r.problem ? "" : r.why || r.go || "",
    left: null,
    open: r.onClick,
  }));
  return [...parked, ...noticed, ...setup];
}

// ── The running task ─────────────────────────────────────────────────────────

/** The operator's moves in plain words (OperatorCore.kt's commands). Its feed also carries
 *  looks, plans, notes, checks and diagnostics; those aren't steps. */
const MOVES = {
  tap: "Tap",
  tap_point: "Tap",
  tap_xy: "Tap",
  long_press: "Hold",
  double_tap: "Double-tap",
  focus: "Select",
  set_text: "Type",
  type: "Type",
  enter: "Press Enter",
  scroll: "Scroll",
  drag: "Drag",
  back: "Go back",
  home: "Go to the Home screen",
  quick_settings: "Open quick settings",
  open_app: "Open",
};
const NAMELESS = new Set(["Tap", "Hold", "Double-tap", "Select"]);
/** The operator cuts a control's name at 30 letters (32 for a spot) and typed words at 24
 *  (describeTarget), without saying so. */
const cutAt = (s, ...n) => (n.includes(s.length) ? `${s}…` : s);

/** One operator line, `tap[3] "Add alarm" — ok [obs:120ms …]`, as "Tap “Add alarm”". */
function moveWords(item) {
  const verb = MOVES[item.step];
  if (!verb) return null;
  const target = String(item.line ?? "")
    .replace(/^(.*?) — (?:ok|failed: .*)(?: \(re-observed\))?(?: \[[^\]]*\])?$/s, "$1")
    .slice(item.step.length)
    .replace(/^\[[^\]]*\]/, "")
    .trim();
  if (item.step === "open_app") return target ? `Open ${target}` : null;
  if (item.step === "scroll") return /^\w+$/.test(target) ? `Scroll ${target}` : verb;
  if (verb === "Type") {
    const words = /(?:^|← )"((?:(?!" ← ").)*)"$/s.exec(target)?.[1];
    return words ? `Type “${cutAt(words, 24)}”` : verb;
  }
  if (!NAMELESS.has(verb)) return verb;
  const name = /^"(.+)"/s.exec(target)?.[1];
  return name ? `${verb} “${cutAt(name, 30, 32)}”` : `${verb} something with no name`;
}

function phoneSteps(items) {
  let app = null;
  const steps = [];
  for (const item of items) {
    const text = moveWords(item);
    if (!text) continue;
    const ok = item.ok !== false;
    if (ok && item.step === "open_app") app = text.slice("Open ".length);
    if (ok && item.step === "home") app = null;
    steps.push({ text, state: ok ? "done" : "failed" });
  }
  // Said before the answer comes; the next line replaces it.
  const last = items[items.length - 1];
  const ask = last?.step === "ask" && /^asking (you: |your OK to )(.*)$/s.exec(last.line);
  if (ask)
    steps.push({
      text: ask[1] === "you: " ? `Asking you: ${ask[2]}` : `Waiting for your OK to ${ask[2]}`,
      state: "now",
    });
  return { app, steps };
}

/** Lines written for people already: the TV's, the PC's, and a chat turn's results. */
function spokenSteps(items) {
  return items.flatMap((item) => {
    if (item.step === "wait" || item.step === "done") return [];
    const line = String(item.line ?? "")
      .split("\n")[0]
      .replace(/^✗\s*/, "")
      .trim();
    // The PC marks what isn't a step ("⏳ rate limited", "⏸ paused") with a sign of its own.
    if (!line || /^\p{Extended_Pictographic}/u.test(line)) return [];
    return [
      {
        text: line.charAt(0).toUpperCase() + line.slice(1),
        state: item.ok === false ? "failed" : "done",
      },
    ];
  });
}

/** A plan sent as a list with the task: the one time the number of steps is known. The
 *  operator's own outline isn't one: it is a guess it changes on the way. "done" here means
 *  passed: the task says which step it is on, and nothing says how each one ended. */
function plannedSteps(task) {
  const texts = (Array.isArray(task.plan) ? task.plan : []).map((s) =>
    oneLine(typeof s === "string" ? s : s?.description || s?.task || s?.action),
  );
  if (!texts.length || !texts.every(Boolean)) return null;
  const at = Number(task.currentStep) || 0; // the one it is on, from 1; 0 before the first
  return texts.map((text, i) => ({
    text,
    state: i + 1 < at ? "done" : i + 1 === at ? "now" : "todo",
  }));
}

/** What it is doing between two steps, where its state says so. */
const STATE_NOW = { verifying: "Checking that it worked", cancelling: "Stopping" };

/** The running task for the home, or null. `total` is a number only for a known list. */
export function homeTask(task) {
  if (!task) return null;
  const items = (task.items ?? []).filter((i) => i.kind === "step");
  const planned = plannedSteps(task);
  const { app, steps } = planned
    ? { app: null, steps: planned }
    : task.kind === "phone"
      ? phoneSteps(items)
      : { app: null, steps: spokenSteps(items) };
  const doing = STATE_NOW[task.status];
  if (doing && !steps.some((s) => s.state === "now")) steps.push({ text: doing, state: "now" });
  return {
    goal: oneLine(task.goal),
    app,
    steps: steps.map((s) => ({ ...s, text: clip(oneLine(s.text), STEP_MAX) })),
    done: steps.filter((s) => s.state === "done").length,
    total: planned ? planned.length : null,
  };
}
