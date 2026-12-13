/**
 * Teach by showing: record the user doing a task once, keep it as a typed workflow
 * candidate, and replay it with no model in the loop.
 *
 *   record (DemoRecorder.kt) → compile (core memory.compile_demonstration)
 *   → candidate in the procedural store → three verified replays → promoted.
 *
 * A replay (WorkflowRunner.kt) only counts when the native receipt says every
 * postcondition held, and the store re-checks that receipt in the core before it
 * counts toward promotion. Drift disables the workflow; so does a failed postcondition.
 * Recording starts only from the Memory view's button, never from a model tool or a
 * remote request.
 */

import { coreCall } from "../core";
import { demonstrationCommand, workflowRunCommand } from "../platform";
import { appMatches } from "./proceduralValidation";
import {
  getPromotedWorkflow,
  listPlaybooks,
  recordVerifiedWorkflowSuccess,
  recordWorkflowDrift,
  recordWorkflowFailure,
  registerWorkflowCandidate,
  type Playbook,
  type WorkflowCandidate,
  type WorkflowDrift,
  type WorkflowEnvironment,
  type WorkflowFailure,
  type WorkflowMutationResult,
  type WorkflowSuccessReceipt,
} from "./proceduralLearning";

/** What DemoRecorder.kt hands over (anchors only; see demonstration.rs). */
export interface Recording {
  package: string;
  appLabel: string;
  versionCode: number;
  events: unknown[];
  end: unknown[];
  truncated: boolean;
  /** `trace` for an operator trace (operatorTraces.ts); absent for a demonstration. */
  source?: string;
}

export interface RecordingStatus {
  recording: boolean;
  finished: boolean;
  steps: number;
  package: string;
  appLabel: string;
}

export interface Compiled {
  ok: boolean;
  problems: string[];
  steps: string[];
  candidate: WorkflowCandidate | null;
}

export interface ReplayResult {
  ok: boolean;
  summary: string;
  promoted?: boolean;
}

interface NativeReply {
  ok?: boolean;
  summary?: string;
}

export async function listRecordableApps(): Promise<{ label: string; packageName: string }[]> {
  const reply = await demonstrationCommand<
    NativeReply & { apps?: { label: string; packageName: string }[] }
  >("apps");
  return reply?.apps ?? [];
}

export async function startRecording(packageName: string): Promise<NativeReply> {
  return (
    (await demonstrationCommand<NativeReply>("start", { packageName })) ?? {
      ok: false,
      summary: "Recording needs the Android app.",
    }
  );
}

export const recordingStatus = () => demonstrationCommand<RecordingStatus & NativeReply>("status");
export const finishRecording = () => demonstrationCommand<NativeReply>("finish");
export const cancelRecording = () => demonstrationCommand<NativeReply>("cancel");

/** The finished recording, handed over once (native forgets it). */
export async function takeRecording(): Promise<Recording | null> {
  const reply = await demonstrationCommand<NativeReply & { recording?: Recording }>("take");
  return reply?.ok && reply.recording ? reply.recording : null;
}

export function compileDemonstration(
  recording: Recording,
  name: string,
  triggers: string[],
): Compiled {
  return coreCall("memory.compile_demonstration", recording, name, triggers);
}

/** Compile and, when it is learnable, store it as a candidate (it can't run on its own yet). */
export function saveDemonstration(
  recording: Recording,
  name: string,
  triggers: string[],
): WorkflowMutationResult & { problems: string[] } {
  const compiled = compileDemonstration(recording, name, triggers);
  if (!compiled.ok || !compiled.candidate) {
    return { ok: false, summary: compiled.problems.join(" "), problems: compiled.problems };
  }
  const existing = listPlaybooks().find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  if (existing && existing.status === "draft") {
    return { ok: false, summary: "A playbook already uses that name; pick another.", problems: [] };
  }
  return {
    ...registerWorkflowCandidate({ ...compiled.candidate, appLabel: recording.appLabel }),
    problems: [],
  };
}

/** A saved playbook's steps in the review screen's words (core memory.describe_workflow). */
export function describeWorkflow(playbook: Playbook): string[] {
  return coreCall("memory.describe_workflow", playbook, playbook.appLabel ?? "");
}

const POLL_MS = 400;
// 24 steps × (3s to find a control + 8s for its result) plus launch time, with room.
const REPLAY_DEADLINE_MS = 6 * 60_000;

function newRunId(): string {
  return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface StatusReply extends NativeReply {
  done?: boolean;
  steps?: { line: string; ok: boolean; kind?: string }[];
  result?: {
    ok: boolean;
    kind: string;
    summary: string;
    driftReason?: string;
    receipt?: WorkflowSuccessReceipt | null;
  };
}

/**
 * Replay a workflow and record the outcome in the store.
 *
 * `mode: "trial"` is the Memory view's test run: a candidate (or a promoted workflow
 * being re-checked). `mode: "promoted"` is the model's `run_workflow`: only a workflow
 * the store has promoted, on an app version its constraint accepts.
 */
export async function replayWorkflow(
  workflowId: string,
  params: Record<string, string>,
  opts: {
    mode: "trial" | "promoted";
    onStep?: (line: string, ok: boolean) => void;
    shouldStop?: () => boolean;
  },
): Promise<ReplayResult> {
  const stored = listPlaybooks().find((p) => p.workflowId === workflowId);
  if (!stored?.app) return { ok: false, summary: "I don't have that learned task." };
  const env = await workflowRunCommand<NativeReply & WorkflowEnvironment>("env", {
    packageName: stored.app.packageName,
  });
  if (!env?.ok) return { ok: false, summary: env?.summary || "Replaying needs the Android app." };
  const environment: WorkflowEnvironment = {
    packageName: env.packageName,
    versionCode: env.versionCode,
    versionName: env.versionName,
  };

  let workflow: Playbook | null;
  if (opts.mode === "promoted") {
    workflow = getPromotedWorkflow(workflowId, environment);
    if (!workflow) {
      return {
        ok: false,
        summary: `“${stored.name}” can't run on its own: it needs three verified test runs on this version of the app first.`,
      };
    }
  } else {
    if (stored.status === "disabled" || stored.status === "draft") {
      return { ok: false, summary: `“${stored.name}” is ${stored.status}; record it again.` };
    }
    if (!appMatches(stored.app, environment)) {
      return {
        ok: false,
        summary: `The installed ${stored.app.packageName} is older than the one it was recorded on.`,
      };
    }
    workflow = stored;
  }

  const runId = newRunId();
  const started = await workflowRunCommand<NativeReply>("start", { workflow, params, runId });
  if (!started?.ok) {
    // Nothing ran, so nothing is recorded against the workflow.
    return { ok: false, summary: started?.summary || "The replay couldn't start." };
  }

  let seen = 0;
  const deadline = Date.now() + REPLAY_DEADLINE_MS;
  let result: StatusReply["result"];
  while (!result) {
    await sleep(POLL_MS);
    if (opts.shouldStop?.()) await workflowRunCommand("cancel");
    const status = await workflowRunCommand<StatusReply>("status", { runId, since: seen });
    for (const step of status?.steps ?? []) opts.onStep?.(step.line, step.ok);
    seen += status?.steps?.length ?? 0;
    if (status?.done && status.result) result = status.result;
    else if (Date.now() > deadline) {
      await workflowRunCommand("cancel");
      // Unknown, not failed: the app may have changed. Nothing is counted either way.
      return {
        ok: false,
        summary: `I lost track of “${workflow.name}” before it finished; check the app.`,
      };
    }
  }

  // The tap the playbook leaves to the user (Send): never pressed, so say so plainly.
  const app = workflow.appLabel || workflow.app?.packageName || "the app";
  const handoff = workflow.handoff?.label
    ? ` Nothing was sent: “${workflow.handoff.label}” in ${app} is left for you to press.`
    : "";
  if (result.ok && result.receipt) {
    const recorded = recordVerifiedWorkflowSuccess(workflowId, result.receipt);
    if (!recorded.ok) {
      return {
        ok: false,
        summary: `“${workflow.name}” ran, but its evidence didn't pass verification (${recorded.summary}), so it doesn't count.${handoff}`,
      };
    }
    return {
      ok: true,
      summary:
        (recorded.promoted
          ? `Done — every step checked. “${workflow.name}” is verified: from now on just say “run ${workflow.name}” and I'll do it.`
          : opts.mode === "trial"
            ? `Done — every step checked. ${recorded.summary}`
            : `Done — every step of “${workflow.name}” checked.`) + handoff,
      promoted: recorded.promoted,
    };
  }

  if (result.kind === "drift") {
    const drift: WorkflowDrift = {
      runId,
      reason: (result.driftReason || "ui_drift") as WorkflowDrift["reason"],
      detail: result.summary,
    };
    recordWorkflowDrift(workflowId, drift);
    return {
      ok: false,
      summary: `${result.summary}. The app's screens have changed, so “${workflow.name}” is off until you record it again.`,
    };
  }
  const kind = (
    ["execution_failed", "postcondition_failed", "cancelled"].includes(result.kind)
      ? result.kind
      : "execution_failed"
  ) as WorkflowFailure["kind"];
  const failed = recordWorkflowFailure(workflowId, { runId, kind, reason: result.summary });
  const off =
    kind === "postcondition_failed" && failed.ok
      ? ` “${workflow.name}” is off until you record it again.`
      : "";
  return { ok: false, summary: kind === "cancelled" ? "Stopped." : `${result.summary}${off}` };
}
