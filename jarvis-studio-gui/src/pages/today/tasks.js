/* tasks.js — what the Today page says about a task: its state in words, when it ended, and which
   entries of the task list are one piece of work. A request that ran on the phone's screen is
   two entries there (the request, and the phone task it started), so they are put together. */
import { TERMINAL_TASK_STATES, ACTIVE_TASK_STATES } from "../../hooks/taskCenter";
import { taskDisplayState } from "../../hooks/workflowTasks";
import { homeTask } from "../../hud/homeFeed";
import { toolActivity } from "../../brain/toolActivity";

/** `running`: it is at it now. A state the list doesn't know is never "done". */
export const STATE_WORDS = {
  queued: "Waiting to start",
  running: "Working on it",
  needs_you: "Needs you",
  completed: "Done",
  partial: "Partly done",
  failed: "Didn’t finish",
  cancelled: "Stopped",
};
export const isBad = (state) => state === "failed" || state === "partial";

const ms = (value) => {
  const at = new Date(value || 0).getTime();
  return Number.isFinite(at) ? at : 0;
};

/** A press of one of the app's own buttons is journalled like any request, under its action's
 *  name ("set_volume"): not something the user asked for in words. */
const BUTTONS = new Set([
  "schedule",
  "reminder",
  "routine",
  "mission",
  "intent",
  "device",
  "power",
  "system",
  "set_volume",
  "tv_control",
  "wake_pc",
  "open_a11y_settings",
]);
const isButton = (t) => t.source === "workflow" && BUTTONS.has(t.goal);

/** The phone task a request started carries the request's id (tools/handlers/phone.ts). */
const startedBy = (task, run) =>
  task.source !== "workflow" &&
  `${task.nativeTaskId ?? ""} ${task.id}`.includes(
    String(run.workflowId).replace(/[^a-zA-Z0-9_-]/g, "_"),
  );

/**
 * The task list as pieces of work, newest first:
 * `{id, goal, said, state, at, active, tasks, main, ms, verified}`. `said`: `goal` is the user's
 * own words. `main` is the entry with the steps. A press of a button only shows when it failed.
 */
export function pieces(tasks) {
  const all = tasks ?? [];
  const runs = all.filter((t) => t.source === "workflow" && t.workflowId);
  const taken = new Set();
  const out = [];
  for (const run of runs) {
    const started = all.filter((t) => !taken.has(t.id) && startedBy(t, run));
    if (isButton(run) && taskDisplayState(run) === "completed") {
      taken.add(run.id);
      continue;
    }
    for (const t of [run, ...started]) taken.add(t.id);
    out.push(piece([run, ...started]));
  }
  for (const t of all) if (!taken.has(t.id)) out.push(piece([t]));
  return out.sort((a, b) => b.at - a.at);
}

function piece(tasks) {
  const [first] = tasks;
  // The one that worked on a screen has the steps and the pictures; the last of them counts.
  const main = tasks.at(-1);
  const active = tasks.some((t) => ACTIVE_TASK_STATES.has(t.status));
  const states = tasks.map(taskDisplayState);
  // A request can end well in its own words while what it started didn't.
  const worst = ["failed", "partial", "needs_you", "cancelled"].find((s) => states.includes(s));
  const state = active
    ? states.find((s) => s === "running") || "queued"
    : states[0] === "completed" && worst
      ? worst
      : states[0];
  const metrics = tasks.find((t) => t.metrics?.elapsed_ms)?.metrics;
  return {
    id: first.id,
    goal: isButton(first) ? toolActivity(first.goal).title : first.goal || "Task",
    said: first.source === "workflow" && !isButton(first),
    state,
    active,
    at: ms(metrics?.ended_at_ms) || Math.max(...tasks.map((t) => ms(t.updatedAt))),
    ms: metrics?.elapsed_ms ?? 0,
    verified: tasks.some((t) => t.verified),
    main,
    tasks,
  };
}

/** Its steps for the thread, in plain words: the moves on the screen when they are known (they
 *  aren't for a task from before JARVIS was last opened), else what each action said. */
export function stepsOf(p) {
  for (const t of [p.main, ...p.tasks]) {
    const { steps } = homeTask(t);
    if (steps.length) return steps;
  }
  return linesOf(p, "completed").map((text) => ({ text, state: "done" }));
}

/** A list from more than one entry, each line once, without those `said` already. */
export function linesOf(p, key, said = []) {
  const seen = new Set(said);
  return p.tasks
    .flatMap((t) => t[key] ?? [])
    .filter((line) => line && !seen.has(line) && seen.add(line));
}

/** The words around how it went, without the ones its steps already say. */
export function summaryOf(p) {
  const text = String(p.main.summary || p.tasks[0].summary || "").trim();
  const known = [...linesOf(p, "completed"), ...(p.main.items ?? []).map((i) => i.line)];
  return !text || known.includes(text) || text === linesOf(p, "completed").join("; ") ? "" : text;
}

export function planLines(plan) {
  if (!Array.isArray(plan)) return [];
  return plan.map((step, i) => {
    if (typeof step === "string") return step;
    return step?.description || step?.action || step?.type || step?.step_id || `Step ${i + 1}`;
  });
}

/** "9 seconds", "2 minutes". */
export function howLong(length) {
  const s = Math.max(1, Math.round(length / 1000));
  if (s < 90) return s === 1 ? "a second" : `${s} seconds`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} minutes` : `${Math.round(m / 60)} hours`;
}

export const isOver = (p) => p.tasks.every((t) => TERMINAL_TASK_STATES.has(t.status));
