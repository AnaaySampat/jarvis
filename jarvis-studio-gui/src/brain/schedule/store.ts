/**
 * On-device agenda / schedule — port of `actions/skills.py` schedule helpers.
 * Persisted in localStorage so the Agenda panel and `manage_schedule` tool work
 * without the Python backend.
 *
 * The decisions are Rust (`core/src/schedule/agenda.rs`); this module is its typed face
 * plus the effects: storage, change listeners and everything that needs local time
 * (`Date` getters/setters), so daylight-saving behaviour is `Date`'s own.
 */

import { coreCall } from "../core";
import { makeKV, readJson, writeJson } from "../memory/store";

export interface ScheduleItem {
  time: string;
  task: string;
  duration?: string | null;
  /** Calendar date this item is FOR, as YYYY-MM-DD.
   *
   *  Buckets are keyed by weekday name only ("friday"), with nothing to say WHICH
   *  Friday, and no code path ever retired a bucket — so "dentist at 10:00 on
   *  friday" reappeared every Friday forever. Stamping the concrete date lets
   *  readRaw drop an item once its day has passed. Absent on rows written before
   *  this existed; those are left alone rather than guessed at. */
  date?: string;
  /** Id of the mirrored event in the system calendar, when one was created. Kept
   *  so a later remove deletes the real event instead of orphaning it. */
  calendarEventId?: number;
}

export interface HudScheduleItem extends ScheduleItem {
  done?: boolean;
  now?: boolean;
}

const KEY = "jarvis.android.schedule.v1";
const kv = makeKV();

/** Local calendar date as YYYY-MM-DD (NOT toISOString, which is UTC and would roll
 *  over at the wrong moment for anyone not on UTC). */
export function localISODate(d: Date = new Date()): string {
  return coreCall("schedule.local_iso_date", d.getFullYear(), d.getMonth(), d.getDate());
}

function readRaw(): Record<string, ScheduleItem[]> {
  const data = readJson<Record<string, ScheduleItem[]>>(kv, KEY, {});
  // Drop items whose date has passed. Pruning HERE covers every reader at once —
  // getTodaySchedule, the get/list count, and findItem — instead of each having to
  // remember. In-memory only: the next ordinary write persists it, and doing it
  // without a write avoids re-entering writeRaw from a read.
  return coreCall("schedule.prune_past", data, localISODate());
}

// ── Change notification ──────────────────────────────────────────────────────
// The agenda is written from two unrelated places: the HUD's own action buttons
// (useBrain's runAction) and, far more often, a tool call inside a conversation
// turn (loop.ts → dispatch). Only the first had a refresh hook, so asking JARVIS
// to "add X to my agenda" wrote to storage, answered "added", and left the panel
// showing stale React state until the next remount — it looked like a lie.
//
// Notifying from the STORE fixes every caller at once, including any added later,
// which a refresh call sprinkled at each call site would not.
type Listener = () => void;
const listeners = new Set<Listener>();

/** Subscribe to agenda changes. Returns an unsubscribe function. */
export function onScheduleChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function writeRaw(data: Record<string, ScheduleItem[]>): boolean {
  const ok = writeJson(kv, KEY, data);
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* a broken subscriber must not roll back a write that already happened */
    }
  }
  return ok;
}

/** `getDay()` of today and of tomorrow: what the Rust side needs to resolve
 *  "today"/"tomorrow" into weekday names. */
function dayFacts(): [number, number] {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return [now.getDay(), tomorrow.getDay()];
}

/** The key a spoken or typed day files under; blank and "today" are today's weekday
 *  (the "said it added it but the agenda is empty" fix is documented in Rust). */
function normaliseDay(day?: string): string {
  return coreCall("schedule.normalise_day", day ?? null, ...dayFacts());
}

/**
 * Epoch ms for an agenda item's "day" + "HH:MM", or 0 when there's no usable time.
 *
 * A calendar event needs a concrete moment; the agenda only stores a weekday name
 * and a clock time. Resolves to the NEXT occurrence of that weekday (today when it
 * matches and the time hasn't passed), which is what "put gym on Friday" means.
 */
export function agendaStartMillis(day: string, time: string, now: Date = new Date()): number {
  const parts = coreCall<[number, number] | null>("schedule.agenda_time_parts", time || "");
  if (!parts) return 0;
  const target = new Date(now);
  target.setHours(parts[0], parts[1], 0, 0);

  const delta = coreCall<number | null>(
    "schedule.agenda_day_delta",
    day,
    ...dayFacts(),
    now.getDay(),
    // Same weekday but the time has already gone → a week out, not in the past.
    target.getTime() <= now.getTime(),
  );
  if (delta == null) return 0;
  target.setDate(target.getDate() + delta);
  return target.getTime();
}

/** The calendar day (YYYY-MM-DD) an item added for `day` is for: the next such weekday, by
 *  its time when it has one. Without a clock time ("gym on Friday", "after lunch") the day
 *  alone decides, today included: it used to get today's date, so an item added for another
 *  day was dropped as past before its day came. */
function dateFor(day: string, time: string): string {
  const now = new Date();
  // "Today at 8:15" said in the evening is still today, not a week from now.
  if (/^\s*(today)?\s*$/i.test(day)) return localISODate(now);
  const start = agendaStartMillis(day, time, now);
  if (start) return localISODate(new Date(start));
  const delta = coreCall<number | null>(
    "schedule.agenda_day_delta",
    day,
    ...dayFacts(),
    now.getDay(),
    false,
  );
  now.setDate(now.getDate() + (delta ?? 0));
  return localISODate(now);
}

/**
 * Zero-pad a clock time to HH:MM so it can be SORTED and COMPARED as a string.
 *
 * Every ordering in this file is `localeCompare` / `<` on the raw stored string, and
 * the model writes whatever it likes — "9:00" is lexicographically GREATER than
 * "13:00", so a 9am item sorted below every afternoon entry and, because
 * `"9:00" < "14:00"` is false, never got marked done: the HUD showed it as the
 * current activity all afternoon. Also accepts "9am" / "7:30 PM" for the same reason.
 * Returns the input untouched when it isn't a clock time at all (a free-text "after
 * lunch" stays as the user wrote it).
 */
export function normaliseTime(raw: string): string {
  return coreCall("schedule.normalise_time", raw || "");
}

/** The date a named day means on its own: today, or the next such weekday. */
export const dateOfDay = (day: string): string => dateFor(day, "");

/** The whole agenda, for what adds or takes several rows at once (a class timetable, study/):
 *  `change` gets it without what is past and returns it as it should be. False when the
 *  phone's storage is full: nothing changed then. */
export function changeAgenda(
  change: (agenda: Record<string, ScheduleItem[]>) => Record<string, ScheduleItem[]>,
): boolean {
  return writeRaw(change(readRaw()));
}
export const readAgenda = readRaw;

/** Structured view for the HUD Agenda panel (today only). */
export function getTodaySchedule(): HudScheduleItem[] {
  const day = normaliseDay("today");
  const out = coreCall<HudScheduleItem[]>(
    "schedule.today_items",
    readRaw()[day] ?? [],
    localISODate(),
  );
  out.sort((a, b) => (a.time || "~").localeCompare(b.time || "~"));
  return coreCall("schedule.mark_today", out, new Date().toTimeString().slice(0, 5));
}

export interface ScheduleResult {
  ok: boolean;
  summary: string;
  /** The item just added or removed. Lets the caller mirror the change into the
   *  system calendar — which is async, so it can't happen in here. */
  item?: ScheduleItem;
}

/** Link a late calendar receipt to exactly one unchanged agenda row, without adding it again. */
export function attachCalendarReceipt(
  day: string,
  expected: ScheduleItem,
  eventId: number,
): boolean {
  const want = { time: expected.time, task: expected.task, date: expected.date };
  const id = Number.isSafeInteger(eventId) ? eventId : null;
  const res = coreCall<{ status: string; key: string; data: Record<string, ScheduleItem[]> }>(
    "schedule.attach_receipt",
    readRaw(),
    day,
    want,
    id,
    ...dayFacts(),
  );
  if (res.status === "already") return true;
  if (res.status !== "attached") return false;
  writeRaw(res.data);
  return coreCall<boolean>("schedule.has_receipt", readRaw()[res.key] ?? [], want, eventId);
}

/** The payload fields `manage_schedule` reads, each as `String(..)` or absent, so the
 *  Rust side sees what `String(payload.x ?? ..)` saw. */
const PAYLOAD_TEXT = ["do", "day", "task", "match", "time", "new_task", "new_time"];

/** Run a schedule action from the HUD or the `manage_schedule` tool. */
export function runSchedule(payload: Record<string, unknown>): ScheduleResult {
  const args: Record<string, unknown> = {};
  for (const k of PAYLOAD_TEXT) if (payload[k] != null) args[k] = String(payload[k]);
  args.calendarEventId = Number(payload.calendarEventId ?? 0);
  // Which calendar day an added item is FOR is `Date` arithmetic, so it's resolved here.
  const when = normaliseTime(String(payload.time ?? ""));
  const [todayGetDay, tomorrowGetDay] = dayFacts();
  const ctx = {
    todayGetDay,
    tomorrowGetDay,
    addDate: dateFor(String(payload.day ?? "today"), when),
    dayDate: dateOfDay(String(payload.day ?? "today")),
  };
  const out = coreCall<{
    data: Record<string, ScheduleItem[]>;
    result: ScheduleResult;
    write: boolean;
    sortDay?: string;
  }>("schedule.run_schedule", readRaw(), args, ctx);
  if (out.sortDay !== undefined) {
    // localeCompare orders by ICU rules a byte comparison would not reproduce, so the
    // sort stays here. (Stable, like the original in-place sort.)
    out.data[out.sortDay]?.sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  }
  if (out.write) writeRaw(out.data);
  return out.result;
}
