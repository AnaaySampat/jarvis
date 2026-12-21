/**
 * PhoneController — the brain's handle on the NATIVE on-phone operator.
 *
 * The operator loop itself (observe → one model command → act → verify) runs in
 * Kotlin: OperatorCore.kt / NativeOperator.kt in tauri-plugin-phone. It used to run
 * here, and a phone task is backgrounded by definition — it drives some other app —
 * while on-device Chromium pauses a hidden WebView's whole task queue ~60s after it
 * leaves the foreground. So the brain only STARTS a task and polls its progress; the
 * task finishes whether or not this WebView is awake.
 *
 * Keep this file dependency-light (only ../types) so both dispatch and the platform
 * facade can import it without a cycle.
 */

import type { ToolResult } from "../types";

export type PhoneRisk = "R0" | "R1" | "R2" | "R3";

/** The user's answer to the up-front consent prompt. `allow_task` is accepted for
 *  the UI's sake and means the same as `allow`: consent covers this one task.
 *  `unanswered`: the prompt went unanswered until its deadline. Not a refusal, and
 *  never reported as one, but nothing runs on it: read a decision with `approved`.
 *  `elsewhere`: the native decision behind the card (`decisionId`) was answered on another
 *  surface (its Send / Cancel notification) first; native ran it or not, and its row says
 *  which. Nothing runs here on it either. */
export type PhoneApprovalDecision = "allow" | "deny" | "allow_task" | "unanswered" | "elsewhere";

/** Why an action didn't run when its prompt went unanswered, after "I didn't send that,
 *  sir — ". Its error (`approval_unanswered`) makes it "blocked", which Tasks shows under
 *  Needs you. */
export const UNANSWERED =
  "you didn't answer in time. It's under Needs you in Tasks; ask again when you're ready.";

/** Whether a decision lets the action run. Anything but an explicit allow is a no. */
export function approved(decision: PhoneApprovalDecision): boolean {
  return decision === "allow" || decision === "allow_task";
}

/** "Which Priya?": a choice between people the user named alike (comms.ts). Picking one
 *  sends nothing; the send or call is still approved on its own card. */
export interface PhoneChoiceRequest {
  /** "Which Priya?" */
  question: string;
  /** The people offered, as saved. */
  options: string[];
  /** What it is for: "Message: “on my way”" or "Voice call". */
  detail: string;
  /** The native question (Decisions.kt) this card answers too: the card closes as
   *  "elsewhere" once its notification is answered first. */
  decisionId?: string;
}

/** The index of the person picked, a cancel, no answer in time, or answered on the
 *  notification first ("elsewhere": the native row says what). */
export type PhoneChoiceAnswer = { pick: number } | "cancel" | "unanswered" | "elsewhere";

export interface PhonePolicyRequest {
  taskId: string;
  risk: PhoneRisk;
  action: string;
  target: string;
  reason: string;
  /** A message's exact words, shown in full on the prompt (send_message only). */
  text?: string;
  /** A file a message attaches (send_message's `file`): its name and what it is, shown on
   *  the prompt so the yes names the file. */
  file?: string;
  /** The name the request used, when the contact was picked from an earlier choice
   *  ("as before for “Priya”", memory/contactChoices.ts), so the card says why. */
  usual?: string;
  /** Who a message or call goes to and the app's id ("whatsapp", "sms", "phone"), for the
   *  approval ledger (memory/approvals.ts); never shown or trusted for anything else. */
  contact?: string;
  app?: string;
  /** Screen-derived text is explicitly untrusted and never grants capabilities. */
  untrustedScreenText: string;
  /** The native decision (Decisions.kt) this card answers too: the card closes as
   *  "elsewhere" once its notification is answered first. */
  decisionId?: string;
}

/** What a phone task does, as the brain's model declares it from the request in any
 *  language (`phone_task`'s `consequence`). Native takes the higher of this and its own
 *  word check (OperatorCore.kt `taskRisk`): look and change run, external asks first,
 *  critical stops at its first risky step. */
export const PHONE_CONSEQUENCES = ["look", "change", "external", "critical"] as const;
export type PhoneConsequence = (typeof PHONE_CONSEQUENCES)[number];

export interface NativeTaskSpec {
  taskId: string;
  /** Exactly-once submission key. Defaults to taskId for legacy callers. */
  idempotencyKey?: string;
  goal: string;
  deadlineAtMs: number;
  /** Empty lets Kotlin classify the goal itself — one classifier, not two. */
  risk: PhoneRisk | "";
  /** phone_task's declared consequence, which Kotlin's classifier never goes below. */
  consequence?: PhoneConsequence | "";
  /** Empty lets Kotlin bind the native Keystore-backed device identity. */
  sourceDeviceId?: string;
  capabilityProfileJson?: string;
  retryBudget?: number;
  typedPlanJson?: string;
}

export interface NativeTaskCheckpoint {
  taskId: string;
  state: "planning" | "policy_check" | "executing" | "verifying" | "suspended";
  step: number;
  receipt: string;
  /** Typed privacy-safe checkpoint; never screen text, secrets, or image data. */
  verifiedCheckpoint?: string;
}

/** One model route, resolved by the brain (which owns endpoints and auth) for the
 *  native operator, which only shapes the request body. Held in native memory only. */
export interface NativeRoute {
  provider: string;
  model: string;
  keyIndex: number;
  url: string;
  headers: Record<string, string>;
  format: "gemini" | "openai";
  /** openai format: which body field caps output (providers disagree). */
  maxTokensField?: "max_completion_tokens" | "max_tokens";
  /** openai format: send reasoning_effort with this value (Groq gpt-oss/qwen only). */
  reasoningEffort?: string;
}

/** A route the native ladder benched mid-task — fed back to the brain's quota table. */
export interface NativeBench {
  provider: string;
  model: string;
  keyIndex: number;
  status: number;
  detail: string;
  retryAfterMs: number | null;
}

export interface OperatorStartResult {
  ok: boolean;
  summary: string;
  /** e.g. accessibility_disabled, needs_consent, no_routes, operator_busy */
  error?: string;
  /** The goal has an external side effect (R2) and the user hasn't approved it yet. */
  needsConsent?: boolean;
}

export interface OperatorStatus {
  ok: boolean;
  summary?: string;
  done?: boolean;
  stepCount?: number;
  /** `kind`: what the step is, as a code (OperatorCore.kt StepKind, or the action that ran). */
  steps?: Array<{ line: string; ok: boolean; kind?: string }>;
  /** The model's latest plan for the task, as its steps (OperatorCore.kt `planItems`). */
  plan?: string[];
  benched?: NativeBench[];
  result?: {
    ok: boolean;
    summary: string;
    error: string | null;
    needsApproval: boolean;
    /** At least one actuation (tap, type, open_app, …) went through on the phone. */
    acted?: boolean;
    findings: string[];
    verificationReceipt: string;
    /** The scorecard's facts (proof.ts): the last app it was in, the model that drove it
     *  ("provider/model"), whose fault an early end was, and what went wrong as a code. */
    app?: string;
    route?: string;
    cause?: string;
    code?: string;
  };
}

export interface PhoneController {
  /** Is the JARVIS AccessibilityService enabled in system Settings? */
  isEnabled(): Promise<boolean>;
  /** Start the native operator on a journal task begun with beginTask. */
  operatorStart(spec: {
    taskId: string;
    goal: string;
    consent: boolean;
    /** What the brain's model declared the task does; "" makes native ask first. */
    consequence: PhoneConsequence | "";
    routesJson: string;
    /** Leave the user in the driven app on success instead of returning to JARVIS. */
    stayInApp: boolean;
    /** Notes from the lessons the user turned on, `[{app, notes}]`; "" = none (proof.ts). */
    lessonsJson: string;
  }): Promise<OperatorStartResult>;
  /** Progress since `since` step lines, and the result once done. */
  operatorStatus(taskId: string, since: number): Promise<OperatorStatus>;
  /** Native task journal (Room). The operator checkpoints natively; the brain begins
   *  tasks, finishes ones that never started, and cancels on the in-app STOP. */
  beginTask?(spec: NativeTaskSpec): Promise<ToolResult>;
  checkpointTask?(checkpoint: NativeTaskCheckpoint): Promise<ToolResult>;
  finishTask?(
    taskId: string,
    state: "succeeded" | "failed" | "suspended" | "cancelled",
    result: string,
    verificationReceipt?: string,
  ): Promise<ToolResult>;
  cancelTask?(taskId: string): Promise<ToolResult>;
  isTaskCancelled?(taskId: string): Promise<boolean>;
}
