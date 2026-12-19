/**
 * App Atlas, the brain's side (MASTERPLAN §2): which learned skill answers a request,
 * learning a skill from a finished phone task, and forgetting what was learned.
 *
 *   phone task passes its check → its trace (OperatorTrace.kt) → compiled with the
 *   user's own words as the template ("message {contact} saying {message}") → a new
 *   candidate, or one more shadow observation of the skill already learned for it
 *   (did the slow way take the same path?).
 *
 * Nothing here turns a skill on. A candidate runs on its own only after three verified
 * test runs, or after its shadow record matched and the user tapped "Turn on" in
 * Memory ▸ Playbooks (`approveFromShadow`, called only from that screen). Learning is
 * never a model tool: it runs after the user's own request, when the App Atlas switch
 * is on, and only from a trace the native checker passed.
 */

import { coreCall } from "../core";
import { atlasEnabled } from "./atlas";
import { compileDemonstration, type Compiled, type Recording } from "./demonstration";
import { forgetTrace, listTraces, type OperatorTrace } from "./operatorTraces";
import {
  listPlaybooks,
  observeShadow,
  registerWorkflowCandidate,
  removeWorkflows,
  workflowReady,
} from "./proceduralLearning";
import type { Playbook } from "./proceduralTypes";
import type { ToolResult } from "../types";

/** The words of `text` the way the core and `OperatorTrace.kt` read them. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/** Every place `part` sits in `words`. */
function places(words: string[], part: string[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + part.length <= words.length; i++) {
    if (part.every((w, j) => words[i + j] === w)) out.push(i);
  }
  return out;
}

/** Learned skills: the ones with a template (a recorded playbook has none). */
const learned = (): Playbook[] => listPlaybooks().filter((p) => p.atlas?.template);

/** The skill a request runs straight away, with its values, or undefined: Atlas on, and
 *  only a skill that is on (promoted and ready on this revision). */
export function atlasSkillFor(
  text: string,
): { workflowId: string; parameters: Record<string, string> } | undefined {
  if (!atlasEnabled()) return undefined;
  const entries = learned()
    .filter((p) => p.status === "promoted" && p.enabled && workflowReady(p))
    .map((p) => ({ workflowId: p.workflowId, template: p.atlas!.template! }));
  if (!entries.length) return undefined;
  return (
    coreCall<{ workflowId: string; parameters: Record<string, string> } | null>(
      "memory.atlas_match",
      text,
      entries,
    ) ?? undefined
  );
}

/** "send {message} to {contact}" → "send … to …": a learned skill's name. */
export function skillName(template: string): string {
  return template.replace(/\{[a-z0-9_]+\}/g, "…").slice(0, 80);
}

/**
 * The trace with the user's own request as its goal: each value the trace found in the
 * model's goal must sit exactly once in the request, or this gives null and the goal's
 * own words stay the template.
 */
export function withRequest(trace: Recording, request: string): Recording | null {
  const goal = wordsOf(trace.goal ?? "");
  const words = wordsOf(request);
  if (!words.length) return null;
  const slots = [];
  for (const slot of trace.goalSlots ?? []) {
    const value = goal.slice(slot.from, slot.to);
    if (!value.length || slot.to > goal.length) return null;
    const at = places(words, value);
    if (at.length !== 1) return null;
    slots.push({ ...slot, from: at[0]!, to: at[0]! + value.length });
  }
  return { ...trace, goal: request, goalSlots: slots };
}

function compileFor(trace: OperatorTrace, request: string): Compiled {
  const mine = withRequest(trace, request);
  if (mine) {
    const out = compileDemonstration(mine, "skill", []);
    if (out.ok && out.candidate?.atlas?.template) return out;
  }
  return compileDemonstration(trace, "skill", []);
}

/** The trace a task with this goal just left, with the goal whole again: native keeps only
 *  its first 120 characters, but its slots count words of all of it (a message's words
 *  come last), so a cut goal has no words where they point. */
async function traceFor(goal: string): Promise<OperatorTrace | undefined> {
  const whole = goal.trim();
  const recent = Date.now() - 5 * 60_000;
  const kept = (await listTraces()).find(
    (t) => t.goal === whole.slice(0, 120) && t.finishedAt >= recent,
  );
  return kept && { ...kept, goal: whole };
}

export type Learned =
  | { kind: "off" | "no_trace" | "not_learnable" | "name_taken" }
  | { kind: "observed"; workflowId: string; matched: boolean }
  | { kind: "learned"; workflowId: string };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After a phone task the checker passed: learn its skill, or tell the skill already
 * learned for this request whether the slow way took its path. `request` is the user's
 * own words, `goal` the task as the operator got it.
 */
export async function learnFromTask(
  request: string,
  goal: string,
  wait: (ms: number) => Promise<unknown> = pause,
): Promise<Learned> {
  if (!atlasEnabled()) return { kind: "off" };
  // The trace is kept just after the task's result is published: look again once.
  let trace = await traceFor(goal);
  if (!trace) {
    await wait(1500);
    trace = await traceFor(goal);
  }
  if (!trace) return { kind: "no_trace" };
  const compiled = compileFor(trace, request);
  const candidate = compiled.candidate;
  const template = candidate?.atlas?.template;
  if (!compiled.ok || !candidate || !template) return { kind: "not_learnable" };

  const live = learned().filter(
    (p) => p.status !== "disabled" && p.app?.packageName === candidate.app.packageName,
  );
  const known =
    live.find((p) => p.atlas?.template === template) ??
    (() => {
      const hit = coreCall<{ workflowId: string } | null>(
        "memory.atlas_match",
        request,
        live.map((p) => ({ workflowId: p.workflowId, template: p.atlas!.template! })),
      );
      return hit ? live.find((p) => p.workflowId === hit.workflowId) : undefined;
    })();
  if (known) {
    const matched = coreCall<boolean>("memory.atlas_same_path", known, candidate);
    const out = observeShadow(known.workflowId, matched);
    if (out.ok) await forgetTrace(trace.id);
    return { kind: "observed", workflowId: known.workflowId, matched };
  }

  const name = skillName(template);
  const clash = listPlaybooks().find((p) => p.name.toLowerCase() === name.toLowerCase());
  // A recorded playbook or another app's skill already has this name: leave it alone.
  if (
    clash &&
    (clash.atlas?.template !== template || clash.app?.packageName !== candidate.app.packageName)
  ) {
    return { kind: "name_taken" };
  }
  const out = registerWorkflowCandidate({
    ...candidate,
    name,
    triggers: [],
    appLabel: trace.appLabel,
  });
  if (!out.ok || !out.workflow) return { kind: "not_learnable" };
  await forgetTrace(trace.id);
  return { kind: "learned", workflowId: out.workflow.workflowId };
}

/** After a model turn: the one phone task it ran, if it passed its check, is learned from. */
export async function learnFromTurn(request: string, results: ToolResult[]): Promise<Learned> {
  if (!atlasEnabled()) return { kind: "off" };
  const tasks = results.filter((r) => r.call?.name === "phone_task");
  if (tasks.length !== 1) return { kind: "no_trace" };
  const [task] = tasks;
  const receipt = (task!.data as { verificationReceipt?: unknown } | undefined)
    ?.verificationReceipt;
  if (!task!.ok || !receipt) return { kind: "no_trace" };
  return learnFromTask(request, String(task!.call!.args.goal ?? ""));
}

/** "Settings: 9" — how many skills Atlas has learned in each app, most first. */
export function atlasAppCounts(): { app: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const p of learned()) {
    if (p.status === "draft") continue;
    const app = p.appLabel || p.app?.packageName || "an app";
    counts.set(app, (counts.get(app) ?? 0) + 1);
  }
  return [...counts]
    .map(([app, count]) => ({ app, count }))
    .sort((a, b) => b.count - a.count || a.app.localeCompare(b.app));
}

export interface ForgetFilter {
  app: string;
  person: string;
  about: string;
  /** One kind of log entry ("calls", "notifications"…), or "" for any. */
  source?: string;
  hours: number;
  all: boolean;
}

const says = (text: string, phrase: string) => {
  const part = wordsOf(phrase);
  return part.length > 0 && places(wordsOf(text), part).length > 0;
};
const inApp = (app: string, label: string, pkg: string) => {
  const a = app.toLowerCase();
  return label.toLowerCase().includes(a) || pkg.toLowerCase().includes(a);
};

/** Does a learned thing fit everything the user named? `text` is what it says
 *  (a template, a task's goal), `at` when it was learned. */
function fits(f: ForgetFilter, text: string, label: string, pkg: string, at: number): boolean {
  if (f.all) return true;
  const checks: boolean[] = [];
  if (f.app) checks.push(inApp(f.app, label, pkg));
  if (f.person) checks.push(says(text, f.person));
  if (f.about) checks.push(says(text, f.about));
  if (f.hours > 0) checks.push(at >= Date.now() - f.hours * 3_600_000);
  return checks.length > 0 && checks.every(Boolean);
}

/**
 * "Forget" (F3) reaching what was learned from phone tasks: the skills App Atlas
 * learned (never a playbook the user recorded) and the kept task traces, wherever they
 * fit everything the user named. A named source is a kind of log entry, which nothing
 * learned here is: "forget my calls from today" must not take today's skills with it.
 */
export async function forgetLearned(f: ForgetFilter): Promise<{ skills: number; traces: number }> {
  if (f.source?.trim()) return { skills: 0, traces: 0 };
  const skills = learned().filter((p) =>
    fits(
      f,
      `${p.atlas!.template} ${p.name}`,
      p.appLabel ?? "",
      p.app?.packageName ?? "",
      p.savedAt,
    ),
  );
  const removed = removeWorkflows(skills.map((p) => p.workflowId));
  let traces = 0;
  for (const t of await listTraces()) {
    if (!fits(f, t.goal, t.appLabel ?? "", t.package, t.finishedAt)) continue;
    if ((await forgetTrace(t.id)).ok) traces++;
  }
  return { skills: removed, traces };
}

/** The sentence a forget adds when it also removed learned skills or task traces. */
export function forgetLearnedLine(n: { skills: number; traces: number }): string {
  const parts: string[] = [];
  if (n.skills) parts.push(`${n.skills} learned ${n.skills === 1 ? "skill" : "skills"}`);
  if (n.traces) parts.push(`${n.traces} kept phone ${n.traces === 1 ? "task" : "tasks"}`);
  return parts.length ? `I also forgot ${parts.join(" and ")}.` : "";
}
