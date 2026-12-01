/** Fail-closed schema and evidence checks for procedural learning v2.
 *
 *  The checks themselves are Rust: `core/src/memory/procedural.rs`. A workflow's
 *  `versionNamePattern` is a JavaScript regular expression written by a model, so the
 *  one thing done here is compiling and running it (`new RegExp`); the verdicts go
 *  into the core. */

import { coreCall } from "../core";
import type { Playbook, WorkflowEnvironment, WorkflowSuccessHistory } from "./proceduralTypes";

export function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** A stable record id: a letter, then up to 127 of letters, digits and `_ . : -`. */
export function isRecordId(value: string): boolean {
  return coreCall("memory.is_record_id", value);
}

/** Does the pattern compile as a JavaScript regular expression? */
function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** Does `versionName` fit the app constraint's name pattern? True when there is no
 *  pattern; false when it doesn't compile. */
function patternMatches(
  app: Playbook["app"] | undefined,
  versionName: string | undefined,
): boolean {
  if (!app?.versionNamePattern) return true;
  try {
    return new RegExp(app.versionNamePattern).test(versionName || "");
  } catch {
    return false;
  }
}

/** Validate a learned workflow: safe metadata, a stable selector per step, a declared
 *  parameter for every typed value, deterministic postconditions, no coordinates or raw
 *  text. Only R0/R1 workflows can be learned. */
export function validateWorkflow(workflow: Playbook): {
  ok: boolean;
  errors: string[];
} {
  const pattern = workflow.app?.versionNamePattern;
  return coreCall(
    "memory.validate_workflow",
    workflow,
    typeof pattern !== "string" || compiles(pattern),
  );
}

/** Make a reference text safe to keep: 2000 characters at most, secrets and codes redacted. */
export function safeReference(text: string): string {
  return coreCall("memory.safe_reference", text);
}

/** Does the app a run happened on fit the workflow's package, version range and name pattern? */
export function appMatches(
  app: NonNullable<Playbook["app"]>,
  environment: WorkflowEnvironment,
): boolean {
  return coreCall(
    "memory.app_matches",
    app,
    environment,
    patternMatches(app, environment.versionName),
  );
}

/** Is this receipt independent, deterministic evidence that this revision worked? */
export function validSuccess(workflow: Playbook, receipt: WorkflowSuccessHistory): boolean {
  return coreCall(
    "memory.valid_success",
    workflow,
    receipt,
    patternMatches(workflow.app, receipt.versionName),
  );
}

/** The recorded successes that count: valid, with each run id and proof digest used once. */
export function qualifyingSuccesses(workflow: Playbook): WorkflowSuccessHistory[] {
  const verdicts = workflow.successHistory.map((receipt) =>
    patternMatches(workflow.app, receipt.versionName),
  );
  const kept = new Set(coreCall<number[]>("memory.qualifying_successes", workflow, verdicts));
  return workflow.successHistory.filter((_, index) => kept.has(index));
}
