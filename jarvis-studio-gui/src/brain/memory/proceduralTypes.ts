/** Typed, versioned records for verified procedural learning. */

export const PLAYBOOK_SCHEMA_VERSION = 2 as const;
export const REQUIRED_VERIFIED_SUCCESSES = 3;

export type WorkflowRisk = "R0" | "R1";
export type WorkflowIdempotency = "repeatable" | "verify_before_retry";
export type WorkflowStatus = "draft" | "candidate" | "promoted" | "disabled";
export type ParameterType = "text" | "number" | "boolean" | "url";
export type WorkflowAction =
  | "open_app"
  | "tap"
  | "long_press"
  | "set_text"
  | "clear_text"
  | "scroll"
  | "back"
  | "home"
  | "wait_for"
  | "read_element"
  /** The keyboard's Enter in a search field (the schema refuses any other field). */
  | "press_enter";

export interface AppVersionConstraint {
  packageName: string;
  minVersionCode: number;
  maxVersionCode?: number;
  versionNamePattern?: string;
}

export interface WorkflowParameter {
  name: string;
  type: ParameterType;
  required: boolean;
}

export interface ParameterReference {
  parameter: string;
}

/** Semantic anchors only: indexes, paths, bounds, and coordinates are absent. */
export interface StableSelector {
  packageName: string;
  resourceId?: string;
  contentDescription?: string;
  testTag?: string;
  role?: "button" | "field" | "list" | "list_item" | "tab" | "switch" | "text";
  /** "The row whose text equals {parameter}" (MASTERPLAN F6): the control's words must
   *  equal this run's value of the parameter. Only on a tap, long-press or wait step, and
   *  only beside a resource id. The words are never stored, only the parameter's name. */
  textEquals?: ParameterReference;
}

export type WorkflowCondition =
  | { kind: "app_foreground"; packageName: string }
  | { kind: "element_present" | "element_absent"; selector: StableSelector }
  | {
      kind: "element_state";
      selector: StableSelector;
      state: "enabled" | "selected" | "checked" | "focused" | "scrollable";
      equals: boolean;
    }
  | { kind: "element_value"; selector: StableSelector; value: ParameterReference }
  | { kind: "structure_changed"; scope: "active_window" | "target_window" };

export interface WorkflowStep {
  stepId: string;
  action: WorkflowAction;
  packageName?: string;
  selector?: StableSelector;
  value?: ParameterReference;
  direction?: "up" | "down" | "left" | "right";
  postconditions: WorkflowCondition[];
}

export interface WorkflowSuccessReceipt {
  runId: string;
  workflowRevision?: number;
  proofDigest: string;
  independentlyVerified: boolean;
  deterministic: boolean;
  verifier: "native_accessibility" | "deterministic_adapter" | "model";
  executorId: string;
  verifierId: string;
  packageName: string;
  versionCode: number;
  versionName?: string;
  checkedPostconditions: number;
  verifiedAt?: number;
}

export interface WorkflowSuccessHistory extends WorkflowSuccessReceipt {
  workflowRevision: number;
  verifiedAt: number;
}

export interface WorkflowFailureHistory {
  runId: string;
  workflowRevision: number;
  kind: "execution_failed" | "postcondition_failed" | "cancelled";
  reason: string;
  failedAt: number;
}

export interface WorkflowDriftHistory {
  runId: string;
  workflowRevision: number;
  reason: "selector_missing" | "selector_ambiguous" | "app_version_changed" | "ui_drift";
  detail: string;
  detectedAt: number;
}

export interface Playbook {
  schemaVersion: typeof PLAYBOOK_SCHEMA_VERSION;
  workflowId: string;
  revision: number;
  name: string;
  triggers: string[];
  status: WorkflowStatus;
  enabled: boolean;
  app: AppVersionConstraint | null;
  parameters: WorkflowParameter[];
  preconditions: WorkflowCondition[];
  procedure: WorkflowStep[];
  risk: WorkflowRisk;
  idempotency: WorkflowIdempotency;
  successHistory: WorkflowSuccessHistory[];
  failureHistory: WorkflowFailureHistory[];
  driftHistory: WorkflowDriftHistory[];
  disabledReason?: string;
  savedAt: number;
  updatedAt: number;
  /** Compatibility/display only. Never sent to a model or executor. */
  steps: string;
  /** The recorded app's name as the phone shows it ("Clock"). Display only. */
  appLabel?: string;
  /** A demonstration's last tap on Send (or the like), left to the user every run: the
   *  replay stops before it and never presses it. Only its label is kept, for the card. */
  handoff?: WorkflowHandoff;
  /** App Atlas: the last tap (Send) that JARVIS asks you about on a decision before it
   *  presses it, every run. Never a pay, delete or sign-in, never in a payment app. */
  brink?: WorkflowBrink;
  /** App Atlas: the request this skill answers, its shadow record and repairs. */
  atlas?: WorkflowAtlas;
  reference?: { format: "legacy_prose"; text: string };
}

export interface WorkflowBrink {
  label: string;
  selector: StableSelector;
  postconditions: WorkflowCondition[];
}

export interface WorkflowAtlas {
  /** "message {search_input} saying {message}": the words of the request, its values
   *  as parameters. */
  template?: string;
  /** The revision the shadow record and your tap belong to. */
  revision?: number;
  /** Did each of the last runs of the slow way take this skill's path? */
  shadow?: boolean[];
  /** When you turned it on in Memory, from its shadow record. Only your tap sets it. */
  approvedAt?: number;
  /** This revision is a repair of `revision`; `heals` repairs in a row. */
  healedFrom?: { revision: number; heals: number };
}

export interface WorkflowCandidate {
  name: string;
  triggers?: string[];
  app: AppVersionConstraint;
  parameters?: WorkflowParameter[];
  preconditions: WorkflowCondition[];
  procedure: WorkflowStep[];
  risk: WorkflowRisk;
  idempotency: WorkflowIdempotency;
  /** Display only: see `Playbook.appLabel`. */
  appLabel?: string;
  handoff?: WorkflowHandoff;
  brink?: WorkflowBrink;
  atlas?: WorkflowAtlas;
}

export interface WorkflowHandoff {
  label: string;
}

export interface WorkflowEnvironment {
  packageName: string;
  versionCode: number;
  versionName?: string;
}

export interface WorkflowMutationResult {
  ok: boolean;
  summary: string;
  workflow?: Playbook;
  promoted?: boolean;
}

export interface WorkflowFailure {
  runId: string;
  kind: WorkflowFailureHistory["kind"];
  reason: string;
  failedAt?: number;
}

export interface WorkflowDrift {
  runId: string;
  reason: WorkflowDriftHistory["reason"];
  detail: string;
  detectedAt?: number;
}
