/* Tool activity in chat (ARCHITECTURE §3): a security allowlist projection. The
 * projection and classification are Rust (`core/src/tools/activity.rs`); this module
 * keeps the observer calls, the clock and the invocation ids. */
import type { ActionSpec, ToolResult } from "./types";
import { agentResult, resultId, type AgentResult } from "./results";
import { coreCall } from "./core";

/** What `core/src/tools/activity.rs` says to do with one task event. */
type TaskStep =
  | { type: "ignore" }
  | { type: "running" }
  | { type: "waiting_for_approval" }
  | { type: "progress"; id: string; kind: ToolProgress["kind"]; state: ToolProgress["state"] };

export type ToolActivityState =
  | "queued"
  | "running"
  | "waiting_for_approval"
  | "completed"
  | "failed"
  | "stopped"
  | "unconfirmed"
  | "not_run";
export interface ToolActivityContext {
  id: string;
  tool: string;
  title: string;
  input: string;
  parentId?: string;
  taskId?: string;
}
export interface ToolProgress {
  id: string;
  kind: "plan" | "tap" | "type" | "scroll" | "open" | "search" | "wait" | "check" | "step";
  state: "reported" | "failed" | "planned";
  at: number;
}
export interface ToolActivityEvent extends ToolActivityContext {
  state: ToolActivityState;
  at: number;
  summary?: string;
  elapsedMs?: number;
  progress?: ToolProgress;
  /** A send parked on its notification (Decisions.kt): the row settles with it. */
  decisionId?: string;
  attached?: boolean;
}
export type ToolActivityObserver = (event: ToolActivityEvent) => void;
export function activityToolName(spec: ActionSpec): string {
  return coreCall("tools.activity_tool_name", String(spec.type), String(spec.do));
}
/** Only explicitly harmless numeric inputs leave the execution layer. Never raw arguments. */
export function toolActivity(
  name: string,
  args: Record<string, unknown> = {},
  id: string = resultId(),
): ToolActivityContext {
  args = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  // Only the five allowlisted fields ever cross into the core.
  const shown = coreCall<{ tool: string; title: string; input: string }>(
    "tools.tool_activity",
    name,
    {
      level: args.level,
      seconds: args.seconds,
      hour: args.hour,
      minute: args.minute,
      agent: args.agent === undefined ? null : String(args.agent),
    },
  );
  return { id, ...shown };
}
export function emitToolActivity(
  observer: ToolActivityObserver | undefined,
  context: ToolActivityContext,
  state: ToolActivityState,
  details: Pick<ToolActivityEvent, "summary" | "elapsedMs" | "decisionId" | "attached"> = {},
): void {
  try {
    observer?.({ ...context, state, at: Date.now(), ...details });
  } catch {
    /* Display observers must never change execution. */
  }
}

/** Classifies a task step without forwarding its screen text or message body. */
export function taskProgress(
  observer: ToolActivityObserver | undefined,
  context: ToolActivityContext,
  event: { event: string; data?: unknown; taskId?: string; seq?: number },
  sequence: number,
): void {
  let step: TaskStep;
  try {
    step = coreCall(
      "tools.task_progress",
      String(event.event),
      event.data ?? null,
      event.seq ?? null,
      sequence,
      context.id,
    );
  } catch {
    return; // An event the core cannot read (circular data...) is not worth a failure.
  }
  const data =
    event.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : {};
  const taskId = event.taskId ?? (typeof data.id === "string" ? data.id : undefined);
  if (step.type === "running" || step.type === "waiting_for_approval") {
    emitToolActivity(observer, { ...context, taskId }, step.type);
    return;
  }
  if (step.type === "ignore") return;
  const progress: ToolProgress = {
    id: step.id,
    kind: step.kind,
    state: step.state,
    at: Date.now(),
  };
  try {
    observer?.({ ...context, taskId, state: "running", at: Date.now(), progress });
  } catch {
    /* Observer only. */
  }
}

/** Re-project on storage as well as emission; never trust arbitrary metadata. */
export function sanitizeActivity(event: ToolActivityEvent): ToolActivityEvent | null {
  if (!event) return null;
  try {
    return coreCall("tools.sanitize_activity", event);
  } catch {
    return null; // Not plain data (circular, BigInt...): nothing safe to keep.
  }
}
export function finishToolActivity(
  observer: ToolActivityObserver | undefined,
  context: ToolActivityContext,
  result: ToolResult,
  started: number,
  ran = true,
): AgentResult {
  const receipt = agentResult(result, "", context.tool);
  const data = result.data as { acted?: boolean; decisionId?: unknown; sent?: boolean; attached?: unknown } | undefined;
  const acted = data?.acted === true;
  // Parked on its notification: the row is settled when that decision is (decisions.ts).
  const decisionId =
    result.error === "approval_parked" && typeof data?.decisionId === "string"
      ? data.decisionId
      : undefined;
  const { state, summary } = coreCall<{ state: ToolActivityState; summary: string }>(
    "tools.finish_activity",
    ran,
    typeof result.error === "string" ? result.error : null,
    acted,
    receipt.status,
    receipt.ok,
  );
  emitToolActivity(observer, context, state, {
    summary,
    elapsedMs: Math.max(0, Date.now() - started),
    ...(decisionId ? { decisionId } : {}),
    ...(data?.sent === false && data.attached && receipt.evidence.length ? { attached: true } : {}),
  });
  return receipt;
}

/** Only call with a receipt already normalized and committed by the workflow journal. */
export function reconcileToolActivity(
  observer: ToolActivityObserver | undefined,
  context: ToolActivityContext,
  receipt: AgentResult,
  started: number,
): void {
  const { state, summary } = coreCall<{ state: ToolActivityState; summary: string }>(
    "tools.reconcile_activity",
    receipt.status,
  );
  emitToolActivity(observer, context, state, {
    elapsedMs: Math.max(0, Date.now() - started),
    summary,
  });
}
