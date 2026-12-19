/**
 * Durable verified procedural learning.
 *
 * Chat-taught prose is reference-only. Executable workflows enter this store
 * through the typed candidate API and need three independent deterministic
 * receipts before they are exposed to either prompt matching or execution.
 */

import { makeKV, readJson, writeJson } from "./store";
import {
  PLAYBOOK_SCHEMA_VERSION,
  REQUIRED_VERIFIED_SUCCESSES,
  type Playbook,
  type WorkflowCandidate,
  type WorkflowDrift,
  type WorkflowEnvironment,
  type WorkflowFailure,
  type WorkflowMutationResult,
  type WorkflowSuccessHistory,
  type WorkflowSuccessReceipt,
  type StableSelector,
  type WorkflowAtlas,
  type WorkflowCondition,
} from "./proceduralTypes";
import { coreCall } from "../core";
import { atlasEnabled } from "./atlas";
import {
  appMatches,
  clone,
  isRecordId,
  objectOf,
  qualifyingSuccesses,
  safeReference,
  validateWorkflow,
  validSuccess,
} from "./proceduralValidation";

export * from "./proceduralTypes";
export { validateWorkflow } from "./proceduralValidation";

const KEY = "jarvis.android.playbooks.v2";
const LEGACY_KEY = "jarvis.android.playbooks.v1";
// Superseded operator caches could contain raw accessibility indexes, typed text,
// targets and screen-derived traces. Nothing in production consumes them now.
const UNSAFE_REPLAY_KEYS = ["jarvis_phone_playbooks", "jarvis_phone_workflows_v2"];
const kv = makeKV();
let idCounter = 0;

function newWorkflowId(): string {
  idCounter += 1;
  return `wf_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function makeDraft(name: string, steps: string, triggers: string[], existing?: Playbook): Playbook {
  const timestamp = Date.now();
  const reference = safeReference(steps);
  return {
    schemaVersion: PLAYBOOK_SCHEMA_VERSION,
    workflowId: existing?.workflowId || newWorkflowId(),
    revision: (existing?.revision || 0) + 1,
    name: name.slice(0, 80),
    triggers: triggers.map((value) => value.slice(0, 100)).slice(0, 12),
    status: "draft",
    enabled: false,
    app: null,
    parameters: [],
    preconditions: [],
    procedure: [],
    risk: "R1",
    idempotency: "verify_before_retry",
    successHistory: existing?.successHistory || [],
    failureHistory: existing?.failureHistory || [],
    driftHistory: existing?.driftHistory || [],
    disabledReason: "Raw prose is reference-only; a typed workflow needs three verified successes.",
    savedAt: existing?.savedAt || timestamp,
    updatedAt: timestamp,
    steps: reference,
    reference: { format: "legacy_prose", text: reference },
  };
}

/** What App Atlas's core says about a skill: whether it may run, why, and its shadow
 *  record ("matched you 4 of 5 times", `promotable` once the user may turn it on). */
export interface AtlasReadiness {
  ready: boolean;
  why: string;
  promotable: boolean;
  matches: number;
  observed: number;
  heals: number;
}

/**
 * May this revision run on its own? Three verified replays, or (App Atlas) a shadow
 * record that matched the slow runs plus the user's tap in Memory, for this very
 * revision, and not too many repairs in a row (core `memory.atlas_readiness`).
 */
export function atlasReadiness(workflow: Playbook): AtlasReadiness {
  // With App Atlas off, a skill runs only on three verified replays, as before Atlas: a
  // tap that turned it on from its shadow record doesn't count (it does again once on).
  const judged =
    workflow.atlas?.approvedAt !== undefined && !atlasEnabled()
      ? { ...workflow, atlas: { ...workflow.atlas, approvedAt: undefined } }
      : workflow;
  return coreCall<AtlasReadiness>(
    "memory.atlas_readiness",
    judged,
    qualifyingSuccesses(workflow).length,
  );
}

export function workflowReady(workflow: Playbook): boolean {
  return atlasReadiness(workflow).ready;
}

function normalizeV2(value: unknown): Playbook | null {
  const row = objectOf(value);
  if (
    !row ||
    row.schemaVersion !== PLAYBOOK_SCHEMA_VERSION ||
    typeof row.name !== "string" ||
    typeof row.workflowId !== "string"
  ) {
    return null;
  }
  const workflow = clone(row) as unknown as Playbook;
  workflow.triggers = Array.isArray(workflow.triggers)
    ? workflow.triggers.filter((item): item is string => typeof item === "string")
    : [];
  workflow.parameters = Array.isArray(workflow.parameters) ? workflow.parameters : [];
  workflow.preconditions = Array.isArray(workflow.preconditions) ? workflow.preconditions : [];
  workflow.procedure = Array.isArray(workflow.procedure) ? workflow.procedure : [];
  workflow.successHistory = Array.isArray(workflow.successHistory) ? workflow.successHistory : [];
  workflow.failureHistory = Array.isArray(workflow.failureHistory) ? workflow.failureHistory : [];
  workflow.driftHistory = Array.isArray(workflow.driftHistory) ? workflow.driftHistory : [];

  if (workflow.status === "draft" && workflow.reference?.format === "legacy_prose") {
    const reference = safeReference(
      typeof workflow.reference.text === "string"
        ? workflow.reference.text
        : typeof workflow.steps === "string"
          ? workflow.steps
          : "",
    );
    workflow.status = "draft";
    workflow.enabled = false;
    workflow.app = null;
    workflow.parameters = [];
    workflow.preconditions = [];
    workflow.procedure = [];
    workflow.steps = reference;
    workflow.reference = { format: "legacy_prose", text: reference };
    return workflow;
  }

  // Typed workflows never retain a prose fallback.
  workflow.steps = "";
  delete workflow.reference;
  const validation = validateWorkflow(workflow);
  if (!validation.ok) {
    workflow.status = "disabled";
    workflow.enabled = false;
    workflow.disabledReason = `Schema validation failed: ${validation.errors.join("; ")}`;
    return workflow;
  }
  const enoughEvidence = workflowReady(workflow);
  if (workflow.status === "promoted" && enoughEvidence) {
    workflow.enabled = true;
  } else if (workflow.status !== "disabled") {
    workflow.status = "candidate";
    workflow.enabled = false;
  }
  return workflow;
}

function save(playbooks: Playbook[]): void {
  writeJson(kv, KEY, playbooks);
}

function load(): Playbook[] {
  // Run on every read, not only when a workflow is saved, so an upgraded install
  // cannot retain captured content indefinitely if the user never teaches again.
  for (const key of UNSAFE_REPLAY_KEYS) {
    try {
      kv.remove(key);
    } catch {
      // Storage may be unavailable, but no replay path is enabled in that case.
    }
  }
  const rawV2 = readJson<unknown>(kv, KEY, []);
  const playbooks = (Array.isArray(rawV2) ? rawV2 : [])
    .map(normalizeV2)
    .filter((item): item is Playbook => Boolean(item));

  // One-way migration. The legacy key is always removed, including when corrupt,
  // so raw steps and secrets cannot linger in their original storage location.
  if (kv.get(LEGACY_KEY) !== null) {
    const rawLegacy = readJson<unknown>(kv, LEGACY_KEY, []);
    if (Array.isArray(rawLegacy)) {
      for (const raw of rawLegacy) {
        const row = objectOf(raw);
        const name = typeof row?.name === "string" ? row.name.trim() : "";
        const steps = typeof row?.steps === "string" ? row.steps.trim() : "";
        if (
          !name ||
          !steps ||
          playbooks.some((item) => item.name.toLowerCase() === name.toLowerCase())
        ) {
          continue;
        }
        const triggers = Array.isArray(row?.triggers)
          ? row.triggers.filter((item): item is string => typeof item === "string")
          : [];
        playbooks.push(makeDraft(name, steps, triggers));
      }
    }
    save(playbooks);
    kv.remove(LEGACY_KEY);
  }
  return playbooks;
}

export function listPlaybooks(): Playbook[] {
  return clone(load());
}

/** Compatibility API: prose is saved only as a disabled, redacted reference. */
export function addPlaybook(
  name: string,
  steps: string,
  triggers: string[],
): WorkflowMutationResult {
  const cleanName = name.trim();
  const cleanSteps = steps.trim();
  if (!cleanName || !cleanSteps) {
    return { ok: false, summary: "I need both a name and the steps to save a playbook." };
  }
  const playbooks = load();
  const existing = playbooks.find((item) => item.name.toLowerCase() === cleanName.toLowerCase());
  if (existing && existing.status !== "draft") {
    return {
      ok: false,
      summary: "A typed workflow already uses that name; remove it explicitly before replacing it.",
    };
  }
  const draft = makeDraft(
    cleanName,
    cleanSteps,
    triggers.map((value) => value.trim()).filter(Boolean),
    existing,
  );
  save([...playbooks.filter((item) => item.workflowId !== draft.workflowId), draft]);
  return {
    ok: true,
    summary: `Saved “${cleanName}” as a disabled reference. It cannot run until a typed version has three independently verified successes.`,
    workflow: clone(draft),
    promoted: false,
  };
}

export function registerWorkflowCandidate(candidate: WorkflowCandidate): WorkflowMutationResult {
  const playbooks = load();
  const cleanName = String(candidate?.name || "").trim();
  const existing = playbooks.find((item) => item.name.toLowerCase() === cleanName.toLowerCase());
  const timestamp = Date.now();
  const workflow: Playbook = {
    schemaVersion: PLAYBOOK_SCHEMA_VERSION,
    workflowId: existing?.workflowId || newWorkflowId(),
    revision: (existing?.revision || 0) + 1,
    name: cleanName,
    triggers: Array.isArray(candidate?.triggers) ? clone(candidate.triggers) : [],
    status: "candidate",
    enabled: false,
    app: candidate?.app ? clone(candidate.app) : null,
    parameters: Array.isArray(candidate?.parameters) ? clone(candidate.parameters) : [],
    preconditions: Array.isArray(candidate?.preconditions) ? clone(candidate.preconditions) : [],
    procedure: Array.isArray(candidate?.procedure) ? clone(candidate.procedure) : [],
    risk: candidate?.risk,
    idempotency: candidate?.idempotency,
    successHistory: existing?.successHistory || [],
    failureHistory: existing?.failureHistory || [],
    driftHistory: existing?.driftHistory || [],
    savedAt: existing?.savedAt || timestamp,
    updatedAt: timestamp,
    steps: "",
  };
  const appLabel = cleanLabel(candidate?.appLabel) || existing?.appLabel;
  if (appLabel) workflow.appLabel = appLabel;
  if (candidate?.handoff) workflow.handoff = clone(candidate.handoff);
  if (candidate?.brink) workflow.brink = clone(candidate.brink);
  // A new revision starts with no shadow record and no tap: only its template carries.
  if (candidate?.atlas?.template) workflow.atlas = { template: candidate.atlas.template };
  const validation = validateWorkflow(workflow);
  if (!validation.ok) {
    return {
      ok: false,
      summary: `Workflow rejected: ${validation.errors.join("; ")}`,
    };
  }
  save([...playbooks.filter((item) => item.workflowId !== workflow.workflowId), workflow]);
  return {
    ok: true,
    summary: `Registered “${workflow.name}” as candidate revision ${workflow.revision}.`,
    workflow: clone(workflow),
    promoted: false,
  };
}

/** An app label for a card: display only (React escapes it), so just bounded. */
const cleanLabel = (value: unknown): string =>
  typeof value === "string" ? value.trim().slice(0, 60) : "";

/**
 * Rename a playbook or change the phrases that bring it up. The procedure is untouched,
 * so its revision and verified runs stand. Checked like a new one: same schema, no
 * consequential words, and no other playbook may already have the name.
 */
export function updatePlaybookDetails(
  workflowId: string,
  name: string,
  triggers: string[],
): WorkflowMutationResult {
  const playbooks = load();
  const workflow = playbooks.find((item) => item.workflowId === workflowId);
  if (!workflow) return { ok: false, summary: "I don't have that playbook any more." };
  const cleanName = name.trim();
  if (!cleanName) return { ok: false, summary: "A playbook needs a name." };
  const taken = playbooks.some(
    (item) => item.workflowId !== workflowId && item.name.toLowerCase() === cleanName.toLowerCase(),
  );
  if (taken) return { ok: false, summary: `Another playbook is already called “${cleanName}”.` };
  const cleanTriggers = [...new Set(triggers.map((t) => t.trim()).filter(Boolean))];
  const edited: Playbook = { ...workflow, name: cleanName, triggers: cleanTriggers };
  // A prose draft has no typed schema to check; a recorded one must still pass it.
  if (workflow.status !== "draft" && !validateWorkflow(edited).ok) {
    return {
      ok: false,
      summary:
        "That name or phrase can't be used: keep it short, and leave out words like send, " +
        "delete, pay or sign in.",
    };
  }
  edited.updatedAt = Date.now();
  save(playbooks.map((item) => (item.workflowId === workflowId ? edited : item)));
  return { ok: true, summary: `Saved “${cleanName}”.`, workflow: clone(edited), promoted: false };
}

/**
 * Give a disabled recorded playbook another chance without recording it again: it goes
 * back to Learning as a new revision, so its earlier verified runs no longer count and it
 * needs three fresh ones before it may run on its own. For when the run failed because
 * of the moment (the app opened on another tab, a slow screen), not because the app changed.
 */
export function retestWorkflow(workflowId: string): WorkflowMutationResult {
  const playbooks = load();
  const workflow = playbooks.find((item) => item.workflowId === workflowId);
  if (!workflow || workflow.status !== "disabled" || !workflow.app || !workflow.procedure.length) {
    return { ok: false, summary: "Only a disabled recorded playbook can be tested again." };
  }
  const retry: Playbook = {
    ...workflow,
    revision: workflow.revision + 1,
    status: "candidate",
    enabled: false,
    updatedAt: Date.now(),
  };
  delete retry.disabledReason;
  if (!validateWorkflow(retry).ok) {
    return { ok: false, summary: `“${workflow.name}” has to be recorded again.` };
  }
  save(playbooks.map((item) => (item.workflowId === workflowId ? retry : item)));
  return {
    ok: true,
    summary: `“${workflow.name}” is back to learning: test-run it ${REQUIRED_VERIFIED_SUCCESSES} times.`,
    workflow: clone(retry),
    promoted: false,
  };
}

/** One repair a replay made (WorkflowRunner.kt `repairs`): selectors only, no screen text. */
export interface WorkflowRepair {
  stepId: string;
  how: string;
  from: StableSelector;
  to: StableSelector;
}

const sameSelector = (a: StableSelector | undefined, b: StableSelector): boolean =>
  Boolean(a) &&
  a!.packageName === b.packageName &&
  (a!.resourceId || "") === (b.resourceId || "") &&
  (a!.contentDescription || "") === (b.contentDescription || "") &&
  (a!.testTag || "") === (b.testTag || "") &&
  (a!.textEquals?.parameter || "") === (b.textEquals?.parameter || "");

/** The replay's own `fix` (WorkflowCore.kt): a repaired selector counts wherever the skill
 *  names it, whichever step or check found the repair; the last repair of one wins. */
function repairer(repairs: WorkflowRepair[]) {
  const good = repairs.filter((r) => r?.to?.packageName && r?.from?.packageName).reverse();
  const fix = (s: StableSelector): StableSelector => {
    const r = good.find((item) => sameSelector(s, item.from));
    return r ? clone(r.to) : s;
  };
  const conditions = (list: WorkflowCondition[]): WorkflowCondition[] =>
    list.map((c) => ("selector" in c ? { ...c, selector: fix(c.selector) } : c));
  return { fix, conditions };
}

/**
 * App Atlas self-healing: a replay repaired some steps (an update renamed or moved a
 * control), so keep the repair as the next revision rather than turning the skill off.
 * The run history stays; the repaired revision has no shadow record and no tap
 * (`memory.atlas_heal`), so it earns trust again like any new revision. A repair only
 * swaps a selector: it never adds a step, and the revision is validated like any other,
 * so it can't make a step consequential. Too many repairs in a row and it stops being
 * ready (`memory.atlas_readiness`).
 */
export function healWorkflow(
  workflowId: string,
  repairs: WorkflowRepair[],
): WorkflowMutationResult {
  const playbooks = load();
  const workflow = playbooks.find((item) => item.workflowId === workflowId);
  if (!workflow || workflow.status === "draft" || !repairs.length) {
    return { ok: false, summary: "Nothing to repair." };
  }
  const healed: Playbook = clone(workflow);
  const { fix, conditions } = repairer(repairs);
  healed.preconditions = conditions(healed.preconditions);
  healed.procedure = healed.procedure.map((step) => ({
    ...step,
    ...(step.selector ? { selector: fix(step.selector) } : {}),
    postconditions: conditions(step.postconditions),
  }));
  if (healed.brink) {
    healed.brink = {
      ...healed.brink,
      selector: fix(healed.brink.selector),
      postconditions: conditions(healed.brink.postconditions),
    };
  }
  healed.revision = workflow.revision + 1;
  healed.status = "candidate";
  healed.enabled = false;
  healed.atlas = coreCall<WorkflowAtlas>(
    "memory.atlas_heal",
    workflow.atlas ?? {},
    workflow.revision,
    healed.revision,
  );
  healed.updatedAt = Date.now();
  delete healed.disabledReason;
  if (!validateWorkflow(healed).ok) {
    return { ok: false, summary: `“${workflow.name}” couldn't be repaired; record it again.` };
  }
  save(playbooks.map((item) => (item.workflowId === workflowId ? healed : item)));
  return {
    ok: true,
    summary: `“${workflow.name}” was repaired as revision ${healed.revision}; it has to earn trust again.`,
    workflow: clone(healed),
    promoted: false,
  };
}

function updateAtlas(
  workflowId: string,
  change: (workflow: Playbook) => WorkflowAtlas,
): WorkflowMutationResult {
  const playbooks = load();
  const workflow = playbooks.find((item) => item.workflowId === workflowId);
  if (!workflow || workflow.status === "draft" || workflow.status === "disabled") {
    return { ok: false, summary: "That skill isn't learning any more." };
  }
  workflow.atlas = change(workflow);
  const promoted = workflowReady(workflow);
  workflow.status = promoted ? "promoted" : "candidate";
  workflow.enabled = promoted;
  workflow.updatedAt = Date.now();
  if (!validateWorkflow(workflow).ok)
    return { ok: false, summary: "That skill's record is invalid." };
  save(playbooks);
  return { ok: true, summary: "", workflow: clone(workflow), promoted };
}

/** App Atlas shadow promotion: did the slow way just take this skill's path? A miss
 *  lowers the score; nothing here can turn the skill on by itself. */
export function observeShadow(workflowId: string, matched: boolean): WorkflowMutationResult {
  return updateAtlas(workflowId, (w) =>
    coreCall<WorkflowAtlas>("memory.atlas_observe", w.atlas ?? {}, w.revision, matched),
  );
}

/** The user's tap in Memory that turns a skill on from its shadow record. Only the UI
 *  calls this (never a model tool), and the core refuses a record that isn't good enough. */
export function approveFromShadow(workflowId: string): WorkflowMutationResult {
  const out = updateAtlas(workflowId, (w) =>
    coreCall<WorkflowAtlas>("memory.atlas_approve", w, Date.now()),
  );
  if (out.ok && !out.promoted)
    return { ...out, ok: false, summary: "It hasn't matched you often enough yet." };
  return out.ok ? { ...out, summary: `“${out.workflow?.name}” is on.` } : out;
}

export function recordVerifiedWorkflowSuccess(
  workflowId: string,
  receipt: WorkflowSuccessReceipt,
): WorkflowMutationResult {
  const playbooks = load();
  const workflow = playbooks.find((item) => item.workflowId === workflowId);
  if (!workflow || workflow.status === "draft") {
    return { ok: false, summary: "Workflow candidate not found." };
  }
  if (workflow.status === "disabled" || !validateWorkflow(workflow).ok) {
    return {
      ok: false,
      summary: "Disabled or invalid workflows cannot collect success evidence.",
    };
  }
  const stored: WorkflowSuccessHistory = {
    ...clone(receipt),
    workflowRevision: receipt.workflowRevision ?? workflow.revision,
    verifiedAt: receipt.verifiedAt || Date.now(),
  };
  if (!validSuccess(workflow, stored)) {
    return {
      ok: false,
      summary: "Success receipt failed independent deterministic verification.",
    };
  }
  if (
    workflow.successHistory.some(
      (item) => item.runId === stored.runId || item.proofDigest === stored.proofDigest,
    )
  ) {
    return { ok: false, summary: "Duplicate success evidence was ignored." };
  }
  workflow.successHistory.push(stored);
  workflow.successHistory = workflow.successHistory.slice(-100);
  // Native gives a receipt only to a run that repaired nothing: repairs in a row start over.
  if (workflow.atlas?.healedFrom) {
    workflow.atlas = coreCall<WorkflowAtlas>("memory.atlas_clean_run", workflow.atlas);
  }
  const verified = qualifyingSuccesses(workflow).length;
  const promoted = workflowReady(workflow);
  workflow.status = promoted ? "promoted" : "candidate";
  workflow.enabled = promoted;
  workflow.disabledReason = undefined;
  workflow.updatedAt = Date.now();
  save(playbooks);
  return {
    ok: true,
    summary: promoted
      ? `Promoted “${workflow.name}” after ${verified} independently verified successes.`
      : `Recorded verified success ${verified}/${REQUIRED_VERIFIED_SUCCESSES} for “${workflow.name}”.`,
    workflow: clone(workflow),
    promoted,
  };
}

export function recordWorkflowFailure(
  workflowId: string,
  failure: WorkflowFailure,
): WorkflowMutationResult {
  const playbooks = load();
  const workflow = playbooks.find((item) => item.workflowId === workflowId);
  if (
    !workflow ||
    !isRecordId(failure.runId || "") ||
    !["execution_failed", "postcondition_failed", "cancelled"].includes(failure.kind)
  ) {
    return { ok: false, summary: "Invalid workflow failure record." };
  }
  workflow.failureHistory.push({
    runId: failure.runId,
    workflowRevision: workflow.revision,
    kind: failure.kind,
    reason: String(failure.reason || "unspecified failure").slice(0, 300),
    failedAt: failure.failedAt || Date.now(),
  });
  workflow.failureHistory = workflow.failureHistory.slice(-100);
  if (failure.kind === "postcondition_failed") {
    workflow.status = "disabled";
    workflow.enabled = false;
    workflow.disabledReason =
      "A deterministic postcondition failed; review and retrain this workflow.";
  }
  workflow.updatedAt = Date.now();
  save(playbooks);
  return {
    ok: true,
    summary:
      failure.kind === "postcondition_failed"
        ? `Disabled “${workflow.name}” after a failed postcondition.`
        : "Recorded the workflow failure.",
    workflow: clone(workflow),
    promoted: false,
  };
}

export function recordWorkflowDrift(
  workflowId: string,
  drift: WorkflowDrift,
): WorkflowMutationResult {
  const playbooks = load();
  const workflow = playbooks.find((item) => item.workflowId === workflowId);
  if (
    !workflow ||
    !isRecordId(drift.runId || "") ||
    !["selector_missing", "selector_ambiguous", "app_version_changed", "ui_drift"].includes(
      drift.reason,
    )
  ) {
    return { ok: false, summary: "Invalid workflow drift record." };
  }
  workflow.driftHistory.push({
    runId: drift.runId,
    workflowRevision: workflow.revision,
    reason: drift.reason,
    detail: String(drift.detail || "UI drift detected").slice(0, 300),
    detectedAt: drift.detectedAt || Date.now(),
  });
  workflow.driftHistory = workflow.driftHistory.slice(-100);
  workflow.status = "disabled";
  workflow.enabled = false;
  workflow.disabledReason =
    "Stable selectors or app constraints drifted; review and retrain this workflow.";
  workflow.updatedAt = Date.now();
  save(playbooks);
  return {
    ok: true,
    summary: `Disabled “${workflow.name}” after UI drift.`,
    workflow: clone(workflow),
    promoted: false,
  };
}

export function getPromotedWorkflow(
  nameTriggerOrId: string,
  environment: WorkflowEnvironment,
): Playbook | null {
  const query = nameTriggerOrId.trim().toLowerCase();
  if (!query) return null;
  const workflow = load().find(
    (item) =>
      item.workflowId.toLowerCase() === query ||
      item.name.toLowerCase() === query ||
      item.triggers.some((trigger) => trigger.toLowerCase() === query),
  );
  if (
    !workflow ||
    workflow.status !== "promoted" ||
    !workflow.enabled ||
    !workflow.app ||
    !validateWorkflow(workflow).ok ||
    !workflowReady(workflow) ||
    !appMatches(workflow.app, environment)
  ) {
    return null;
  }
  return clone(workflow);
}

export function removePlaybook(nameOrQuery: string): WorkflowMutationResult {
  const query = nameOrQuery.trim().toLowerCase();
  if (!query) return { ok: false, summary: "Which playbook should I forget?" };
  const playbooks = load();
  // Exact name wins. Otherwise a substring match is only acted on when it is
  // UNAMBIGUOUS: this used to filter out every playbook whose name contained the
  // query and still report the singular "Forgot the playbook.", so "forget the
  // meeting playbook" silently deleted both "morning meeting setup" and "team
  // meeting notes" — including a promoted workflow whose verified receipts cannot
  // be recovered.
  const exact = playbooks.filter((item) => item.name.toLowerCase() === query);
  const matches = exact.length
    ? exact
    : playbooks.filter((i) => i.name.toLowerCase().includes(query));

  if (!matches.length) {
    return {
      ok: false,
      summary: `I don't have a playbook matching “${nameOrQuery}”.`,
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      summary: `“${nameOrQuery}” matches ${matches.length} playbooks (${matches
        .map((i) => `“${i.name}”`)
        .join(", ")}). Tell me the exact name and I'll forget that one.`,
    };
  }

  const target = matches[0]!;
  save(playbooks.filter((item) => item !== target));
  return { ok: true, summary: `Forgot the playbook “${target.name}”.` };
}

/** Remove these workflows by id (F3 forget of what App Atlas learned). How many went. */
export function removeWorkflows(ids: string[]): number {
  if (!ids.length) return 0;
  const playbooks = load();
  const kept = playbooks.filter((item) => !ids.includes(item.workflowId));
  if (kept.length !== playbooks.length) save(kept);
  return playbooks.length - kept.length;
}

export function describePlaybooks(): WorkflowMutationResult {
  const playbooks = load();
  if (!playbooks.length) {
    return { ok: true, summary: "You haven't taught me any playbooks yet." };
  }
  const lines = playbooks.map((item) => {
    const verified = qualifyingSuccesses(item).length;
    const progress =
      item.status === "candidate" ? ` ${verified}/${REQUIRED_VERIFIED_SUCCESSES}` : "";
    const triggers = item.triggers.length ? ` (${item.triggers.join(", ")})` : "";
    return `${item.name} [${item.status}${progress}]${triggers}`;
  });
  return { ok: true, summary: `Your playbooks: ${lines.join("; ")}.` };
}

/** Promoted, enabled, valid and verified enough to run: what `run_workflow` may run. */
const runnableWorkflows = () =>
  load().filter(
    (item) =>
      item.status === "promoted" &&
      item.enabled &&
      item.app &&
      validateWorkflow(item).ok &&
      workflowReady(item),
  );

/** Is any workflow runnable? Decides whether `run_workflow` is offered. */
export const hasPromotedWorkflows = (): boolean => runnableWorkflows().length > 0;

/**
 * Metadata-only prompt exposure. Procedure bodies, selectors, prose references,
 * and history details never enter model context.
 */
export function playbooksPromptHint(): string {
  const promoted = runnableWorkflows();
  // Recorded by demonstration but not runnable: named (no id, nothing else) so "run my
  // X playbook" gets the reason instead of "what would you like to do with it?" — with
  // nothing here the model had no run tool and no idea X existed (live, 2026-12-11).
  // Prose drafts (no app) are never runnable and stay out of the prompt entirely.
  const runnable = new Set(promoted.map((item) => item.workflowId));
  const waiting = load().filter((item) => item.app && !runnable.has(item.workflowId));
  if (!promoted.length && !waiting.length) return "";
  const lines = promoted.map((item) => {
    const parameters =
      item.parameters
        .map((parameter) => `${parameter.name}:${parameter.type}${parameter.required ? "!" : "?"}`)
        .join(",") || "none";
    const versions = `${item.app!.minVersionCode}-${item.app!.maxVersionCode ?? "latest"}`;
    return (
      `- workflow_id=${item.workflowId}; name=${JSON.stringify(item.name)}; ` +
      `triggers=${JSON.stringify(item.triggers)}; package=${item.app!.packageName}; ` +
      `version_code=${versions}; parameters=${parameters}; risk=${item.risk}; ` +
      `verified_runs=${qualifyingSuccesses(item).length}`
    );
  });
  const notReady = waiting.map((item) => {
    const left = REQUIRED_VERIFIED_SUCCESSES - qualifyingSuccesses(item).length;
    const why =
      item.status === "candidate"
        ? `needs ${left} more verified test run${left === 1 ? "" : "s"} (Memory ▸ Playbooks ▸ Test run)`
        : item.status === "disabled"
          ? "disabled after a failed or changed run; record it again in Memory ▸ Playbooks"
          : "not runnable on this app version or not verified; test-run it in Memory ▸ Playbooks";
    return `- name=${JSON.stringify(item.name)}; ${why}`;
  });
  const sections = [
    "PLAYBOOKS\nPlaybooks (also called workflows) are tasks the user taught JARVIS by showing " +
      "it, in Memory ▸ Playbooks. A request to run, do or start one by name (“run my gym " +
      "playbook”), or a request that is that task, means run it now, or say why it can't run " +
      "yet: do not ask what to do with it. manage_playbook never runs anything.",
  ];
  if (lines.length) {
    sections.push(
      "Ready to run. Run one only with run_workflow and its workflow_id; never reconstruct " +
        "its steps or copy this metadata into phone_task. The native executor resolves fresh " +
        "selectors and verifies every postcondition:\n" +
        lines.join("\n"),
    );
  }
  if (notReady.length) {
    sections.push(
      "Recorded but NOT runnable yet. If asked to run one of these, don't run it any other " +
        "way (not phone_task): tell the user it can't run on its own yet and why:\n" +
        notReady.join("\n"),
    );
  }
  return "\n" + sections.join("\n");
}
