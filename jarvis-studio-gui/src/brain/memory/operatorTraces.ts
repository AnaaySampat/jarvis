/**
 * Learn from my phone tasks (MASTERPLAN F6, the forward operator trace).
 *
 * When the switch is on, the native operator keeps a trace of each phone task the
 * checker passed (`OperatorTrace.kt`): for every step it took, the kind of action and
 * the control it acted on, by resource id and description, the same anchors a
 * demonstration keeps (`DemoRecorder.kt`). Typed text, the words on screen and password
 * fields are never kept. Where a tapped row's words equalled something the task typed
 * or a phrase of its goal, the trace says only that ("the row said the typed value"),
 * which compiles to the selector "the row whose text equals {parameter}".
 *
 * Traces stay on the phone (`OperatorTraceStore.kt`: the last 20, for 14 days, outside
 * backups) and the switch is off until the user turns it on; turning it off deletes
 * them. Nothing here runs on its own: a trace becomes a playbook only from the user's
 * tap in Memory ▸ Playbooks, and that playbook is a candidate like a recorded one,
 * needing three verified test runs before it can run on its own.
 */

import { demonstrationCommand } from "../platform";
import {
  compileDemonstration,
  saveDemonstration,
  type Compiled,
  type Recording,
} from "./demonstration";
import type { WorkflowMutationResult } from "./proceduralTypes";

/** One kept trace: a recording plus what it was for. */
export interface OperatorTrace extends Recording {
  id: string;
  /** The task's goal, cut to 120 characters. */
  goal: string;
  finishedAt: number;
  source: "trace";
}

export interface TraceStatus {
  /** The switch: off until the user turns it on. */
  enabled: boolean;
  count: number;
  /** False off the Android app. */
  available: boolean;
}

interface NativeReply {
  ok?: boolean;
  summary?: string;
}

export async function traceStatus(): Promise<TraceStatus> {
  const reply = await demonstrationCommand<NativeReply & { enabled?: boolean; count?: number }>(
    "trace_status",
  );
  return {
    enabled: reply?.enabled === true,
    count: typeof reply?.count === "number" ? reply.count : 0,
    available: Boolean(reply),
  };
}

/** Turn learning from phone tasks on or off. Off deletes every kept trace. */
export async function setTracing(enabled: boolean): Promise<NativeReply> {
  return (
    (await demonstrationCommand<NativeReply>("trace_config", { enabled })) ?? {
      ok: false,
      summary: "Learning from phone tasks needs the Android app.",
    }
  );
}

const isTrace = (value: unknown): value is OperatorTrace => {
  const t = value as Partial<OperatorTrace> | null;
  return Boolean(
    t &&
      typeof t.id === "string" &&
      typeof t.package === "string" &&
      t.package &&
      Array.isArray(t.events) &&
      Array.isArray(t.end),
  );
};

/** The kept traces, newest first. */
export async function listTraces(): Promise<OperatorTrace[]> {
  const reply = await demonstrationCommand<NativeReply & { traces?: unknown[] }>("trace_list");
  return (reply?.traces ?? [])
    .filter(isTrace)
    .map((t) => ({ ...t, source: "trace" as const, appLabel: t.appLabel || t.package }))
    .sort((a, b) => b.finishedAt - a.finishedAt);
}

export async function forgetTrace(id: string): Promise<NativeReply> {
  return (await demonstrationCommand<NativeReply>("trace_delete", { id })) ?? { ok: false };
}

export async function forgetAllTraces(): Promise<NativeReply> {
  return (await demonstrationCommand<NativeReply>("trace_clear")) ?? { ok: false };
}

/** A playbook name from the task's goal: its first line, up to 80 characters. */
export function defaultPlaybookName(trace: OperatorTrace): string {
  const first = (trace.goal || "").split(/\r?\n/)[0].replace(/\s+/g, " ").trim();
  const name = first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
  return name || `Task in ${trace.appLabel || trace.package}`;
}

export interface AssessedTrace {
  trace: OperatorTrace;
  compiled: Compiled;
}

/** What each trace would compile to (core memory.compile_demonstration). */
export function assessTraces(traces: OperatorTrace[]): AssessedTrace[] {
  return traces.map((trace) => ({
    trace,
    compiled: compileDemonstration(trace, defaultPlaybookName(trace), []),
  }));
}

/** "2 of 5 recent phone tasks could become playbooks." */
export function coverageLine(assessed: AssessedTrace[]): string {
  const total = assessed.length;
  if (total === 0) return "No phone tasks kept yet. Finished tasks appear here.";
  const learnable = assessed.filter((a) => a.compiled.ok).length;
  const tasks = total === 1 ? "phone task" : "phone tasks";
  if (learnable === 0) {
    return total === 1
      ? "Your 1 recent phone task can't become a playbook yet."
      : `None of your ${total} recent ${tasks} can become playbooks yet.`;
  }
  return `${learnable} of ${total} recent ${tasks} could become ${learnable === 1 ? "a playbook" : "playbooks"}.`;
}

/**
 * Make a playbook from a trace: compile it, keep it as a candidate (it still needs three
 * verified test runs), then forget the trace, which has nothing left to give.
 */
export async function makePlaybookFromTrace(
  trace: OperatorTrace,
  name: string,
  triggers: string[],
): Promise<WorkflowMutationResult & { problems: string[] }> {
  const out = saveDemonstration(trace, name, triggers);
  if (out.ok) await forgetTrace(trace.id);
  return out;
}
