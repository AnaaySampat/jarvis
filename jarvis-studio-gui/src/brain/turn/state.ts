/**
 * The state one turn's rounds share (loop.ts `runTurnSteps`). It was a set of closure
 * variables; it is one object per turn, created by `newTurnState` and passed to every
 * phase, so two turns running at once never share any of it.
 */

import type { ActionSpec, ChatMessage, ToolDeclaration, ToolResult } from "../types";
import type { DispatchDeps } from "../tools/dispatch";
import type { Workflow, WorkflowJournal } from "../workflow";
import type { LLMReply } from "../providers";
import { canonical } from "../tools/operations";
import { LOAD_TOOLS } from "../tools/registry";
import { pastResults } from "../replyChecks";
import type { ToolActivityContext } from "../toolActivity";

const MAX_TOOL_ROUNDS = 3; // backstop against runaway tool loops (cf. cycle guard)

/** load_tools-only rounds that don't count against the round cap. One was free: a chain
 *  needing two groups ("dnd, the top stories and kill the timer") spent its budget loading
 *  them (2026-12-04). Bounded so a model can't loop on loading. */
const FREE_LOAD_ROUNDS = 3;

/**
 * The steps of a request that were refused and may never have run. A call refused for its
 * own sake (not offered, invalid) counts as run once any call to that tool runs later, its
 * corrected retry; one refused as another step of the request (a second phone task, a step
 * reached for after the last round) counts as run only if that same call ran.
 */
export class NotRun {
  private entries: Array<{ name: string; sig?: string }> = [];
  /** Refused for this tool's own sake: a later call to the tool makes up for it. */
  addTool(name: string): void {
    this.entries.push({ name });
  }
  /** This very call was refused as a step: only the same call later makes up for it. */
  addCall(name: string, args: Record<string, unknown> | undefined): void {
    this.entries.push({ name, sig: callSig(name, args ?? {}) });
  }
  /** The refused steps nothing later in the turn made up for, by tool name. */
  neverRan(ran: Array<{ name: string; args: Record<string, unknown> }>): string[] {
    const names = new Set(ran.map((c) => c.name));
    const sigs = new Set(ran.map((c) => callSig(c.name, c.args)));
    return this.entries
      .filter((e) => (e.sig ? !sigs.has(e.sig) : !names.has(e.name)))
      .map((e) => e.name);
  }
}

export interface CallRecord {
  sig: string;
  resultSig: string;
}

export interface ActivityEntry {
  context: ToolActivityContext;
  started: number;
}

export interface TurnState {
  // Fixed for the turn.
  deps: DispatchDeps;
  onFallback: ((msg: string) => void) | undefined;
  fullTools: ToolDeclaration[] | undefined;
  journal: WorkflowJournal;
  run: Workflow;
  /** This turn's receipts (runTurn's `executionResults`), in order. */
  toolResults: ToolResult[];
  /** The chat row of each receipt still waiting on a native outcome, by result id. */
  resultActivities: Map<string, ActivityEntry>;
  userText: string;
  past: ReturnType<typeof pastResults>;
  /** tv_control is only on offer with a TV set up; without one there's nothing to look at. */
  tvOffered: boolean;

  // Changed by the phases as the turn goes.
  convo: ChatMessage[];
  /** This turn's palette; load_tools widens it for the rest of the turn. */
  tools: ToolDeclaration[];
  calledTools: string[];
  callHistory: CallRecord[];
  lastRefusal: ToolResult | undefined;
  claimChecked: boolean;
  phoneActedAndFailed: boolean;
  completedPhoneTask: ToolResult | undefined;
  uncertainEffect: boolean;
  /** The action each effect of this turn ran, by operation id: what a later call is
   *  compared with when its outcome is unknown. Memory only (message bodies). */
  effectSpecs: Map<string, ActionSpec>;
  /** Calls refused as a step of the request, not as a repeat (not offered here; a second
   *  phone task; one the model reached for after the last round). If one never ran later
   *  in the turn, the request isn't done, whatever the model says. */
  notRun: NotRun;
  /** The rounds ran out while the model was still moving (its last round reached the
   *  dispatcher): steps may be missing. A last round of refused retries isn't that. */
  ranOut: boolean;
  /** The last round of tool calls reached the dispatcher at least once. */
  lastRoundMoved: boolean;
  observedForContinuation: boolean;
  /** Loaded groups widen the palette for the rest of the turn. */
  loaded: Set<string>;
  /** Rounds spent only on load_tools don't count against the cap, this many more times. */
  freeLoadRounds: number;
  maxRounds: number;
  progressSignatures: string[];
  attempted: number;
}

/** The start of `runTurnSteps`: everything its rounds share. */
export function newTurnState(
  messages: ChatMessage[],
  tools: ToolDeclaration[],
  deps: DispatchDeps,
  onFallback: ((msg: string) => void) | undefined,
  fullTools: ToolDeclaration[] | undefined,
  journal: WorkflowJournal,
  run: Workflow,
  toolResults: ToolResult[],
  resultActivities: Map<string, ActivityEntry>,
): TurnState {
  const convo = [...messages];
  const calledTools: string[] = [];
  const callHistory: CallRecord[] = [];
  const userText = run.objective;
  const past = pastResults(messages);
  const uncertainEffect = Boolean(
    run.operations?.some(
      (op) =>
        !op.resultId ||
        run.results.find((r) => r.result_id === op.resultId)?.status === "unverified",
    ),
  );
  const observedForContinuation = !deps.resumeRun;
  const tvOffered = [...tools, ...(fullTools ?? [])].some((t) => t.name === "tv_control");
  const loaded = new Set<string>();
  const maxRounds = Number.isFinite(deps.maxToolRounds)
    ? Math.max(1, Math.min(12, Math.floor(deps.maxToolRounds!)))
    : MAX_TOOL_ROUNDS;
  return {
    deps,
    onFallback,
    fullTools,
    journal,
    run,
    toolResults,
    resultActivities,
    userText,
    past,
    tvOffered,
    convo,
    tools,
    calledTools,
    callHistory,
    lastRefusal: undefined,
    claimChecked: false,
    phoneActedAndFailed: false,
    completedPhoneTask: undefined,
    uncertainEffect,
    effectSpecs: new Map(),
    notRun: new NotRun(),
    ranOut: false,
    lastRoundMoved: false,
    observedForContinuation,
    loaded,
    freeLoadRounds: FREE_LOAD_ROUNDS,
    maxRounds,
    progressSignatures: [],
    attempted: 0,
  };
}

/** One round's tool calls: what the model asked for and what the round has started. */
export interface RoundState {
  reply: LLMReply;
  /** Signatures of this round's successful calls (budget extension reads them). */
  successful: string[];
  /** Signatures of every call this round that reached the dispatcher, worked or not. */
  attempted: string[];
  /** Start only contiguous, validated independent reads. A write is always a barrier. */
  startedReads: Map<number, Promise<ToolResult>>;
  activities: Map<number, ActivityEntry>;
  /** The palette the round's read batches are validated against, fixed at its start. */
  authorized: ToolDeclaration[];
}

export function newRound(turn: TurnState, reply: LLMReply): RoundState {
  return {
    reply,
    successful: [],
    attempted: [],
    startedReads: new Map<number, Promise<ToolResult>>(),
    activities: new Map<number, ActivityEntry>(),
    authorized: [
      ...(turn.fullTools ?? turn.tools),
      ...turn.tools.filter((tool) => tool.name === LOAD_TOOLS),
    ],
  };
}

/** Coarse signature for a tool call — same shape twice in a row is the stuck signal. */
export function callSig(name: string, args: Record<string, unknown>): string {
  return `${name}:${JSON.stringify(canonical(args))}`;
}

/** True when the last recorded call had the exact same call + result as this one. */
export function stuckOnRepeat(history: CallRecord[], sig: string, resultSig: string): boolean {
  const last = history[history.length - 1];
  return last !== undefined && last.sig === sig && last.resultSig === resultSig;
}

/** A phone task that went through with at least one action on the phone and then failed.
 *  Running another — reworded or not — repeats what it already did. Live 2026-10-19, "click
 *  a photo": the first task stopped after 4 shutter taps, and the chat model re-ran it with
 *  a new goal 6 s later, which took 4 more. */
export function actedAndFailed(r: ToolResult): boolean {
  return !r.ok && (r.data as { acted?: boolean } | undefined)?.acted === true;
}

/** Whether an effect this request already ran is still unverified. */
export function unverifiedEffect(run: Workflow): boolean {
  return unverifiedOperations(run).length > 0;
}

/** The effects this request already ran whose receipts are still unverified. */
export function unverifiedOperations(run: Workflow): NonNullable<Workflow["operations"]> {
  return (run.operations ?? []).filter(
    (op) => run.results.find((r) => r.result_id === op.resultId)?.status === "unverified",
  );
}
