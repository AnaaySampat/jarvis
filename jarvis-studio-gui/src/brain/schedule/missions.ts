/**
 * Missions (MASTERPLAN idea 4, first slice): a goal JARVIS checks on once a day, for days,
 * by READING only. "Every evening, read the coaching group's messages and tell me if the
 * timetable changed." Each check runs on the phone with JARVIS closed (Missions.kt): it
 * reads the sources the mission names (messages from the native event log, the calendar),
 * makes one native model call (ModelPlan.kt), writes the outcome to the mission's progress
 * log and posts it as a notification hidden on the lock screen. It never sends, calls,
 * taps or changes a setting.
 *
 * The phone owns the missions and their logs: a check writes its own outcome while the
 * WebView sleeps, so there is one store, native. The decisions (checking a request, the
 * preview, the words, which mission a stop means) are the Rust core's,
 * `core/src/schedule/mission.rs`, the same one the native runner asks over JNI. This
 * module keeps the effects: the native calls, ids, the clock, and the previews waiting
 * for the user's yes.
 *
 * Nothing is saved until the user has seen what it will read and when: `add` without
 * `confirmed` only previews, and a confirmed `add` saves only a mission previewed, exactly,
 * in an earlier request (the request's STOP signal is its identity; a request with none
 * can't confirm). So a model that previews and confirms in one turn saves nothing.
 */

import { coreCall } from "../core";
import {
  eventLogConfig,
  missionDelete,
  missionList,
  missionRunNow,
  missionSave,
  missionStop,
  type MissionReply,
} from "../platform";
import type { ToolResult } from "../types";
import { localISODate } from "./store";

export type MissionSource =
  { kind: "messages"; app: string; from: string; keywords: string[] } | { kind: "calendar" };

export type MissionStatus =
  "started" | "on_track" | "needs_attention" | "done" | "failed" | "skipped";

/** One check in a mission's progress log. */
export interface MissionEntry {
  date: string;
  at: number;
  status: MissionStatus;
  note: string;
  report: string;
  /** Why it failed or was skipped (`no_model`, `late`…). */
  code: string;
}

export interface Mission {
  id: string;
  objective: string;
  success: string;
  /** The daily check, HH:MM. */
  time: string;
  /** getDay() numbers (0 = Sunday). */
  days: number[];
  sources: MissionSource[];
  /** The last day it checks, YYYY-MM-DD. */
  until: string;
  callsPerTick: number;
  created: number;
  state: "active" | "stopped" | "expired";
  ended?: number;
  lastRun: string;
  /** Oldest first. */
  log: MissionEntry[];
}

/** What the tool hands over, typed as `manage_mission` declares it. */
export interface MissionInput {
  objective?: string;
  success?: string;
  time?: string;
  /** Weekday codes (mon…sun); none = every day. */
  days?: string[];
  app?: string;
  from?: string;
  keywords?: string[];
  calendar?: boolean;
  until?: string;
}

/** A mission for the screen (core `mission_view`). */
export interface MissionView {
  id: string;
  objective: string;
  success: string;
  state: string;
  active: boolean;
  when: string;
  until: string;
  reads: string[];
  /** Newest first; a check left "started" long ago reads "Interrupted". */
  log: {
    date: string;
    at: number;
    label: string;
    status: string;
    note: string;
    report: string;
  }[];
}

interface Checked {
  ok: boolean;
  summary: string;
  mission?: Mission;
  key?: string;
}

const OFF_DEVICE =
  "Missions run on the phone, with JARVIS closed: they need the JARVIS app on Android.";

/** Previews waiting for the user's yes: the request's key → the request that showed it. */
const pending = new Map<string, { request: object | undefined; at: number }>();
/** A preview older than this needs showing again. */
export const PREVIEW_TTL_MS = 30 * 60_000;

function prune(now: number): void {
  for (const [key, p] of pending) if (now - p.at > PREVIEW_TTL_MS) pending.delete(key);
}

/** Test seam: forget the waiting previews. */
export function clearMissionPreviews(): void {
  pending.clear();
}

function newId(now: number): string {
  return `ms-${now.toString(36)}-${Math.random().toString(36).slice(2, 8).padEnd(4, "0")}`;
}

/** The phone's missions, newest last; null off-device, or where the shell has no native
 *  store (the desktop build answers `ok: false`) or couldn't read it. */
export async function listMissions(): Promise<Mission[] | null> {
  const res = await missionList();
  if (!res?.ok) return null;
  return Array.isArray(res.missions) ? (res.missions as Mission[]) : [];
}

/** The tool's arguments as the core reads them (every key, nothing undefined). */
function inputOf(input: MissionInput) {
  return {
    objective: input.objective ?? "",
    success: input.success ?? "",
    time: input.time ?? "",
    days: input.days ?? [],
    app: input.app ?? "",
    from: input.from ?? "",
    keywords: input.keywords ?? [],
    calendar: input.calendar === true,
    until: input.until ?? "",
  };
}

/** Check a request against what this phone has, and build the mission and its preview. */
async function checked(input: MissionInput, list: Mission[] | null, now: number): Promise<Checked> {
  const log = list === null ? null : await eventLogConfig("get");
  return coreCall<Checked>("schedule.mission_check", inputOf(input), {
    today: localISODate(new Date(now)),
    now,
    id: newId(now),
    active: (list ?? []).filter((m) => m.state === "active").length,
    native: list !== null,
    eventLog: log?.enabled === true,
    notificationAccess: log?.access === true,
  });
}

/** `add` without the user's yes: what it will read and when, and nothing saved. */
export async function previewMission(
  input: MissionInput,
  request?: object,
  now = Date.now(),
): Promise<ToolResult> {
  const c = await checked(input, await listMissions(), now);
  if (!c.ok || !c.key) return { ok: false, summary: c.summary };
  prune(now);
  pending.set(c.key, { request, at: now });
  return {
    ok: true,
    summary:
      `Not saved yet. ${c.summary} Tell the user this and ask whether to start it. Only after ` +
      "they say yes, call manage_mission add again with the same values and confirmed true.",
  };
}

/** When a just-saved mission first checks, from the native scheduler's own reply. */
function savedNote(res: MissionReply): string {
  const parts: string[] = [];
  if (typeof res.nextAt === "number" && res.nextAt > 0) {
    const at = new Date(res.nextAt).toLocaleString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    parts.push(`Its first check is ${at}.`);
    if (res.exact === false) parts.push("Android may run it a few minutes late.");
  } else parts.push("The phone has no check time for it yet.");
  if (res.notifications === false)
    parts.push("JARVIS's notifications are off, so its reports won't show until they're on.");
  return parts.join(" ");
}

/** `add` with the user's yes. Saved only when this exact mission was previewed in an
 *  earlier request; otherwise it's previewed now and nothing is saved. */
export async function createMission(
  input: MissionInput,
  request?: object,
  now = Date.now(),
): Promise<ToolResult> {
  const list = await listMissions();
  if (list === null) return { ok: false, summary: OFF_DEVICE };
  const c = await checked(input, list, now);
  if (!c.ok || !c.mission || !c.key) return { ok: false, summary: c.summary };
  prune(now);
  const seen = pending.get(c.key);
  // No identity to tell the requests apart (a path with no STOP signal): never a yes.
  if (!seen || request === undefined || seen.request === request) {
    pending.set(c.key, { request: seen?.request ?? request, at: seen?.at ?? now });
    return {
      ok: false,
      error: "needs_confirmation",
      summary:
        `Not saved: the user hasn't seen and agreed to this mission yet. ${c.summary} Tell ` +
        "the user this and ask; save it only after they say yes, in their next message.",
    };
  }
  const res = await missionSave(JSON.stringify(c.mission));
  if (!res?.ok)
    return { ok: false, summary: res?.summary || "The phone couldn't save the mission." };
  pending.delete(c.key);
  return {
    ok: true,
    summary: `Started the mission “${c.mission.objective}”. ${savedNote(res)}`,
    data: { id: c.mission.id },
  };
}

/** The one running mission `query` names, by id or words from its objective. */
function resolveIn(list: Mission[], query: string): { hit?: Mission; error?: string } {
  const r = coreCall<{ hit?: number; error?: string }>("schedule.mission_resolve", list, query);
  return r.hit === undefined ? { error: r.error ?? "No such mission." } : { hit: list[r.hit] };
}

/** Stop a mission: no more checks; its log is kept. Only when the user asks. */
export async function stopMission(query: string): Promise<ToolResult> {
  const list = await listMissions();
  if (list === null) return { ok: false, summary: OFF_DEVICE };
  const { hit, error } = resolveIn(list, query);
  if (!hit) return { ok: false, summary: error! };
  if (hit.state !== "active") return { ok: true, summary: `“${hit.objective}” isn't running.` };
  const res = await missionStop(hit.id);
  return res?.ok
    ? { ok: true, summary: `Stopped the mission “${hit.objective}”. Its log is kept.` }
    : { ok: false, summary: res?.summary || "The phone couldn't stop it." };
}

/** Delete a mission and its log (the Missions card's button, by id). */
export async function deleteMission(id: string): Promise<ToolResult> {
  const res = await missionDelete(id);
  if (!res) return { ok: false, summary: OFF_DEVICE };
  return res.ok
    ? { ok: true, summary: "Deleted the mission and its log." }
    : { ok: false, summary: res.summary || "The phone couldn't delete it." };
}

/** Check a mission now (the Missions card's button, by id): it counts as today's check.
 *  Queued, not done: the outcome comes as its notification and in its log. */
export async function checkMissionNow(id: string): Promise<ToolResult> {
  const res = await missionRunNow(id);
  if (!res) return { ok: false, summary: OFF_DEVICE };
  return res.ok
    ? {
        ok: true,
        summary: "Checking it now. The result comes as a notification and in its log.",
      }
    : { ok: false, summary: res.summary || "The phone couldn't start the check." };
}

/** The missions for the model, reports labelled as data. */
export async function describeMissions(now = Date.now()): Promise<ToolResult> {
  const list = await listMissions();
  if (list === null) return { ok: false, summary: OFF_DEVICE };
  return { ok: true, summary: coreCall("schedule.mission_describe", list, now) };
}

/** A mission for the Missions card. */
export function missionView(m: Mission, now = Date.now()): MissionView {
  return coreCall("schedule.mission_view", m, now);
}
