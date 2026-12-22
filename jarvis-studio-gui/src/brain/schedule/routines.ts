/**
 * Named routines — one store for both "run my bedtime routine" (a voice macro) and
 * "brief me every morning at 8" (the same thing with a time attached).
 *
 * A routine is only saved text. Running it hands that text to an ordinary brain turn,
 * so every step still goes through tools/dispatch and reports its own real result —
 * there is deliberately no second execution path here (ARCHITECTURE §3).
 *
 * Timed routines fire from the WebView (useBrain) while JARVIS is open, or when it's
 * opened within CATCH_UP_MIN of the due time. While it's closed the WebView is paused, so
 * every save also hands the timed ones to a native alarm (RoutineAlarms.kt) that posts
 * "Time for <name>" at the time. Tapping it opens JARVIS, and useBrain runs the routine
 * the same way as any other: nothing runs, and nothing counts as run, until then.
 *
 * The decisions (day specs, what is due, validation, name matching, the merge with the
 * PC) are Rust: `core/src/schedule/routines.rs`. This module keeps the effects: storage,
 * the native alarm and arrival calls, and the clock.
 */

import { coreCall } from "../core";
import { makeKV, readJson, writeJson } from "../memory/store";
import {
  type PlanRun,
  type RoutineAlarm,
  type RoutineSchedule,
  scheduleRoutineAlarms,
  syncArrivals,
  takePlanRuns,
} from "../platform";
import { localISODate } from "./store";

export interface Routine {
  name: string;
  /** The steps, in plain English — becomes the user turn when the routine runs. */
  prompt: string;
  /** HH:MM, or absent for a routine that only runs when asked. */
  time?: string;
  /** "daily" | "weekdays" | "weekends" | "mon,wed,fri". */
  days: string;
  /** Local date (YYYY-MM-DD) of its last run, so it fires once a day. A run caught up after
   *  midnight, or from a notice tapped later, has the day it was due (`dueDay`). */
  lastRun?: string;
  /** "home": runs when the phone gets home (ArrivalWatcher.kt) instead of at a time. */
  trigger?: "home";
  /** When it was last saved (ms) — the newest edit wins a sync (memory/sync.ts). */
  updatedAt?: number;
  /** The device whose clock fires it when timed: a routine synced from the PC is
   *  listed and runs by name here, but its time is the PC's. Absent = this phone. */
  origin?: "phone" | "pc";
  /** Timed only: fill its notification in with a read-only briefing, weather and
   *  today's calendar (RoutineBrief.kt, MASTERPLAN F1). Set from the form. */
  brief?: boolean;
  /** Timed only: the phone runs it by itself at its time, with JARVIS closed, when its
   *  words compile to safe steps (PlanRunner.kt, MASTERPLAN F2). Set from the form;
   *  off by default. */
  background?: boolean;
}

export interface RoutineResult {
  ok: boolean;
  summary: string;
  routine?: Routine;
}

const KEY = "jarvis.android.routines.v1";
/** routine key → when it was removed (ms): tombstones for memory/sync.ts. */
const GONE_KEY = "jarvis.android.routines.gone.v1";
/** Routine name → the day a failed run was handed back (unmarkRoutineRan), once a day. */
const RETRIED_KEY = "jarvis.android.routines.retried.v1";
const kv = makeKV();

/** How long after its due time a routine still counts as "due" — so opening JARVIS at
 *  8:40 catches an 8:00 briefing, but opening it at 22:00 doesn't brief you on the
 *  morning. */
export const CATCH_UP_MIN = 120;

/** Seeded once so a new user has something to say on day one; after that they're
 *  ordinary routines — edit or remove them like any other. Steps name a device only
 *  "if" it's set up: tv_control / pc_task aren't advertised without one, and the
 *  model reports the skip instead of pretending. */
export const STARTER_ROUTINES: readonly Routine[] = [
  {
    name: "movie night",
    prompt:
      "If the TV is set up, open Netflix on the TV. If a PC is paired, set the PC's volume to 0. " +
      "Turn on Do Not Disturb on this phone. Say which steps you skipped because a device isn't set up.",
    days: "daily",
  },
  {
    name: "bedtime",
    prompt:
      "If the TV is set up, turn the TV off. If a PC is paired, lock the PC. " +
      "Turn on Do Not Disturb on this phone. Say which steps you skipped because a device isn't set up.",
    days: "daily",
  },
];
const STARTERS_KEY = "jarvis.android.routines.starters.v1";

function load(): Routine[] {
  const raw = readJson<unknown>(kv, KEY, []);
  const list = (Array.isArray(raw) ? raw : []).filter(
    (r): r is Routine => !!r && typeof r.name === "string" && typeof r.prompt === "string",
  );
  if (!readJson(kv, STARTERS_KEY, false)) {
    writeJson(kv, STARTERS_KEY, true);
    const seeded = coreCall<Routine[]>("schedule.with_starters", list, STARTER_ROUTINES);
    save(seeded);
    return seeded;
  }
  return list;
}

function save(list: Routine[]): void {
  writeJson(kv, KEY, list);
  schedule(list);
}

/** The native scheduler's reply to the latest save. */
let scheduled: Promise<RoutineSchedule | null> = Promise.resolve(null);

/** save() is the one place the list changes, so it's the one place that reschedules. */
function schedule(list: Routine[]): void {
  scheduled = scheduleRoutineAlarms(routineAlarms(list));
  void syncArrivals(homeRoutines(list));
}

/** The "when I get home" routines this phone watches for (not the PC's), with the day
 *  each last ran, so a second arrival that day doesn't post a notification that does
 *  nothing when tapped (tappedRoutine refuses it). */
export function homeRoutines(list: Routine[]): { name: string; lastRun: string }[] {
  return coreCall("schedule.home_routines", list);
}

/** On launch: the native alarms may predate this store (an upgrade, a reinstall). */
export function syncRoutineAlarms(): void {
  schedule(load());
}

/** Whether any routine this phone fires asks for a briefing, so the phone needs a
 *  place to fetch weather for. */
export function wantsBriefing(list: Routine[] = load()): boolean {
  return routineAlarms(list).some((a) => a.brief);
}

/** getDay() indexes a spec covers, or null when the spec isn't understood. The form
 *  reads a saved spec back into its day picker with it. */
export function parseDays(spec: string): Set<number> | null {
  const days = coreCall<number[] | null>("schedule.parse_days", spec);
  return days ? new Set(days) : null;
}

/** The timed routines in the shape RoutineAlarms.kt takes. */
export function routineAlarms(list: Routine[]): RoutineAlarm[] {
  return coreCall("schedule.routine_alarms", list);
}

/** What a just-saved timed routine will really do, from the native scheduler's reply to
 *  that save, so it never promises a notification the phone can't post. */
export async function timedRoutineNote(r: Routine): Promise<string> {
  const s = await scheduled;
  return coreCall("schedule.timed_note", r.time ?? null, s, CATCH_UP_MIN);
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The routine a tapped notification is for, unless it's gone or already ran on or after
 *  the notification's day (a WebView reload reads the same tap again). */
export function tappedRoutine(name: string, date: string): Routine | undefined {
  const r = load().find((x) => x.name === name);
  return r && !(r.lastRun && r.lastRun >= date) ? r : undefined;
}

/** A list of weekday codes as the spec routines and alarms store ("weekdays",
 *  "mon,wed,fri"); "" for none. */
export function daysSpec(codes: string[]): string {
  return coreCall("schedule.days_spec", codes);
}

/** When a routine runs, in words for the screen: "When you ask", "Every day at 08:00",
 *  "Mon, Wed, Fri at 18:30". Reads days with the same parser that schedules them. */
export function routineWhen(r: Pick<Routine, "time" | "days" | "origin" | "trigger">): string {
  return coreCall("schedule.routine_when", r);
}

/** Exact name wins; otherwise a substring is only accepted when it names one routine. */
function resolve(list: Routine[], query: string): { hit?: Routine; error?: string } {
  const res = coreCall<{ hit?: number; error?: string }>(
    "schedule.resolve_routine",
    list.map((r) => r.name),
    query,
  );
  return res.hit === undefined ? { error: res.error } : { hit: list[res.hit] };
}

export function listRoutines(): Routine[] {
  return load();
}

/** Fired on `globalThis` when a routine with a briefing is saved: the phone needs the place
 *  its weather is for before JARVIS can be swiped away (useMemorySync). */
export const BRIEFING_SAVED = "jarvis-briefing-saved";

export function addRoutine(input: {
  name: string;
  prompt: string;
  /** 24-hour HH:MM, to run it at a time of day. */
  time?: string;
  /** Weekday codes ("mon"…"sun"); none = every day. */
  days?: string[];
  /** Run it on getting home instead of at a time. */
  at_home?: boolean;
  /** The form's briefing switch; absent (a spoken edit) keeps what it was. */
  brief?: boolean;
  /** The form's "run with JARVIS closed" switch; absent keeps what it was. */
  background?: boolean;
}): RoutineResult {
  const before = load();
  const res = coreCall<{ ok: boolean; summary: string; routine?: Routine; list?: Routine[] }>(
    "schedule.add_routine",
    before,
    input,
    Date.now(),
  );
  if (!res.ok || !res.routine || !res.list) return { ok: false, summary: res.summary };
  save(res.list);
  markRoutineGone([routineKey(res.routine.name)], 0);
  if (res.routine.brief) globalThis.dispatchEvent?.(new Event(BRIEFING_SAVED));
  return { ok: true, routine: res.routine, summary: res.summary };
}

/** The on-screen form's save. Unlike a spoken "make a routine…" it won't overwrite a
 *  different routine that already has the typed name. An edit (`was` = its old name)
 *  keeps the routine's place in the list and today's run — so changing the steps of a
 *  routine that already ran doesn't run it again, and one re-timed later today waits
 *  for tomorrow — and the old name only goes once the new one has passed addRoutine's
 *  checks. */
export function saveRoutine(input: Parameters<typeof addRoutine>[0], was?: string): RoutineResult {
  const list = load();
  const slot = coreCall<{ at?: number; duplicate?: string }>(
    "schedule.edit_slot",
    list.map((r) => r.name),
    input.name,
    was ?? null,
  );
  if (slot.duplicate) return { ok: false, summary: slot.duplicate };
  const res = addRoutine(input);
  if (!res.ok || slot.at === undefined) return res;
  const edited = coreCall<{ routine: Routine; list: Routine[]; goneKey?: string }>(
    "schedule.finish_edit",
    list, // the pre-add list, so this also drops the old name
    slot.at,
    res.routine,
  );
  if (edited.goneKey !== undefined) markRoutineGone([edited.goneKey]);
  save(edited.list);
  return { ...res, routine: edited.routine };
}

export function removeRoutine(query: string): RoutineResult {
  const list = load();
  const { hit, error } = resolve(list, query);
  if (!hit) return { ok: false, summary: error! };
  save(list.filter((r) => r !== hit));
  markRoutineGone([routineKey(hit.name)]);
  return { ok: true, summary: `Removed the routine “${hit.name}”.` };
}

export function describeRoutines(): RoutineResult {
  return { ok: true, summary: coreCall("schedule.describe_routines", load()) };
}

/** Lets "movie night" on its own run the routine — without the names in the prompt the
 *  model can't tell a routine from an ordinary request. Names are the user's own text. */
export function routinesPromptHint(): string {
  return coreCall(
    "schedule.routines_prompt_hint",
    load().map((r) => r.name),
  );
}

/** The turn a run hands the brain. */
export function routineTurn(r: Routine): string {
  return coreCall("schedule.routine_turn", r.name, r.prompt);
}

const dayBefore = (now: Date) =>
  localISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));

/** The phone's clock as the core reads it (`Clock` in routines.rs). */
function clock(now: Date) {
  return {
    today: localISODate(now),
    yesterday: dayBefore(now),
    minutes: now.getHours() * 60 + now.getMinutes(),
    day: now.getDay(),
    now: now.getTime(),
  };
}

/** The day whose run of `r` is due now, if one is. After midnight that can be yesterday:
 *  last night's 23:30 can still be caught up, and counting that run as today's would skip
 *  tonight's. */
function dueDay(r: Routine, now: Date): string | null {
  return coreCall("schedule.routine_due_day", r, clock(now), CATCH_UP_MIN);
}

/** Look a routine up for a voice run, and count it as the run that is due, or today's. */
export function claimRoutine(query: string, now: Date = new Date()): RoutineResult {
  const list = load();
  const { hit, error } = resolve(list, query);
  if (!hit) return { ok: false, summary: error! };
  hit.lastRun = dueDay(hit, now) ?? localISODate(now);
  save(list);
  return { ok: true, routine: hit, summary: routineTurn(hit) };
}

/** Timed routines whose moment has come and whose run for it hasn't happened. */
export function dueRoutines(now: Date = new Date()): Routine[] {
  const list = load();
  const due = coreCall<number[]>("schedule.due_routines", list, clock(now), CATCH_UP_MIN);
  return due.map((i) => list[i]!);
}

/** One step of a plan the phone runs by itself, as the core compiled it. */
export interface PlanStep {
  kind: "device" | "volume" | "call";
  /** The step in words: "Turning on Do Not Disturb", "Calling Mom". */
  says: string;
}

/** The plan the phone would run for these words with JARVIS closed, or null when any
 *  part needs JARVIS itself (the model, a timer, an app, a question). The same compiler
 *  the alarm list uses (schedule/plan.rs), so the form's preview is what will run. */
export function routinePlan(prompt: string): { steps: PlanStep[] } | null {
  return coreCall("schedule.routine_plan", prompt);
}

/** Routines the phone ran by itself while JARVIS was closed count as that day's run,
 *  so the WebView never runs one a second time. */
export async function syncPlanRuns(take: () => Promise<PlanRun[]> = takePlanRuns): Promise<number> {
  const runs = await take();
  if (!runs.length) return 0;
  const list = load();
  let changed = 0;
  for (const run of runs) {
    const r = list.find((x) => x.name === run.name);
    if (r && ISO_DAY.test(run.date) && !(r.lastRun && r.lastRun >= run.date)) {
      r.lastRun = run.date;
      changed++;
    }
  }
  if (changed) save(list);
  return changed;
}

/** What markRoutineRan did: the day it counted the run for, and the one that replaced. */
export interface RunMark {
  day: string;
  previous?: string;
}

/** Counts a run before it starts (so a slow turn isn't started twice), for the day it was
 *  due. One from a tapped notice is the notice's own day's (`tapDate`): last night's, tapped
 *  in the morning, must not stand for tonight's. Returns what unmarkRoutineRan needs. */
export function markRoutineRan(
  name: string,
  now: Date = new Date(),
  tapDate = "",
): RunMark | undefined {
  const noticed = ISO_DAY.test(tapDate) ? tapDate : undefined;
  const list = load();
  const r = list.find((x) => x.name === name);
  if (!r) return undefined;
  // An old notice tapped while a later run is due is that run: it isn't started again after.
  const due = dueDay(r, now);
  const day = noticed && (!due || noticed > due) ? noticed : (due ?? localISODate(now));
  const previous = r.lastRun;
  r.lastRun = day;
  save(list);
  return { day, ...(previous === undefined ? {} : { previous }) };
}

/** A run that failed (the turn wasn't taken, or ended in an error) doesn't count: its mark
 *  goes back to what it replaced, so the routine is due again. Once per day's run: a routine
 *  that keeps failing stays marked rather than retrying every tick. Returns whether it was
 *  handed back. */
export function unmarkRoutineRan(
  name: string,
  mark: RunMark | undefined,
  now: Date = new Date(),
): boolean {
  if (!mark) return false;
  const retried = readJson<Record<string, string>>(kv, RETRIED_KEY, {});
  if (retried[name] === mark.day) return false;
  const list = load();
  const r = list.find((x) => x.name === name);
  if (!r || r.lastRun !== mark.day) return false; // gone, or changed since
  r.lastRun = mark.previous;
  if (mark.previous === undefined) delete r.lastRun;
  save(list);
  // A run can still be due from yesterday on; older days drop out here.
  const since = dayBefore(now);
  const kept = Object.entries(retried).filter(([, day]) => day >= since);
  writeJson(kv, RETRIED_KEY, Object.fromEntries([...kept, [name, mark.day]]));
  return true;
}

// ── One memory with the PC (memory/sync.ts) ─────────────────────────────────

/** A routine's identity across devices: its name, lower-cased. */
export function routineKey(name: string): string {
  return coreCall("schedule.routine_key", name);
}

function routineTombstones(): Record<string, number> {
  return readJson<Record<string, number>>(kv, GONE_KEY, {});
}

function markRoutineGone(keys: string[], at: number = Date.now()): void {
  const gone = coreCall<[string, number][]>(
    "schedule.mark_gone",
    Object.entries(routineTombstones()),
    keys,
    at,
    Date.now(),
  );
  writeJson(kv, GONE_KEY, Object.fromEntries(gone));
}

/** One routine as both devices send it: days as "daily" or "mon,wed,fri". */
export interface SyncedRoutine {
  key: string;
  ts: number;
  deleted?: boolean;
  name?: string;
  prompt?: string;
  time?: string;
  days?: string;
  trigger?: "home";
  origin?: "phone" | "pc";
}

/** Routines added, changed or removed here since `since` (ms; inclusive — a repeat
 *  is harmless). */
export function routineChanges(since: number): SyncedRoutine[] {
  return coreCall(
    "schedule.routine_changes",
    load(),
    Object.entries(routineTombstones()),
    since,
    STARTER_ROUTINES,
  );
}

/** Merge the PC's routine changes in, newest wins. True when anything here changed. */
export function applyRoutineChanges(entries: SyncedRoutine[]): boolean {
  const res = coreCall<{ list: Routine[]; gone: [string, number][]; changed: boolean }>(
    "schedule.apply_routine_changes",
    load(),
    Object.entries(routineTombstones()),
    entries.slice(0, 1000),
    STARTER_ROUTINES,
  );
  if (res.changed) save(res.list);
  writeJson(kv, GONE_KEY, Object.fromEntries(res.gone));
  return res.changed;
}
