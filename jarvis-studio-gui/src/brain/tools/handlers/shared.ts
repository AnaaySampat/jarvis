/**
 * Shared vocabulary for the per-domain tool handlers: the `DispatchDeps` bag every
 * action runs with, the `Handler` signature, and the small helpers handlers share.
 *
 * Handlers are NOT an execution path of their own. `../dispatch.ts` is the only caller
 * (validation, availability, activity, journaling and the verification check all live
 * there); nothing else imports these modules to run a tool (CLAUDE.md rule 1).
 */

import type { ActionSpec, ToolResult } from "../../types";
import type { BrainConfig } from "../../config";
import type { Platform } from "../../platform";
import type { MemoryStore } from "../../memory/store";
import type { LocationService } from "../location";
import type {
  PhoneApprovalDecision,
  PhoneChoiceAnswer,
  PhoneChoiceRequest,
  PhonePolicyRequest,
} from "../../operator/controller";
import type { HttpToolCtx } from "../http";
import type { TvShell } from "../../remote/tv";
import type { AgentResult } from "../../results";
import type { WorkflowJournal } from "../../workflow";
import type { AvailabilityMap } from "../availability";
import type { ToolActivityContext, ToolActivityObserver } from "../../toolActivity";

export interface DispatchDeps {
  onToolActivity?: ToolActivityObserver;
  toolActivity?: ToolActivityContext;
  getToolAvailability?: () => Promise<AvailabilityMap>;
  reconcileActionOutcome?: (resultId: string) => Promise<ToolResult>;
  /** Stable identity committed before a side effect; never a provider-generated call ID. */
  operationId?: string;
  /** Extra research rounds remain bounded and do not widen the tool scope. */
  maxToolRounds?: number;
  /** An already claimed checkpoint; only WorkflowRecovery may provide this. */
  resumeRun?: import("../../workflow").Workflow;
  verifyCompletion?: (
    task: string,
    results: AgentResult[],
    answer: string,
    onRouteEvent?: (event: import("../../ask").RouteEvent) => void,
  ) => Promise<import("../../completion").CompletionVerdict>;
  journal?: WorkflowJournal;
  readAgentResult?: (id: string) => AgentResult | undefined;
  consultAgent?: (
    agent: string,
    question: string,
    parent?: ToolActivityContext,
  ) => Promise<ToolResult>;
  informationOnly?: boolean;
  platform: Platform;
  memory: MemoryStore;
  /** Active brain config — gives the HTTP tools the user's keys + selected model. */
  config: BrainConfig;
  /** The user's location source for weather / places / "near me" search. */
  location: LocationService;
  /** Phase 3: a connected remote-PC link, or null when no PC is paired. */
  remote?: {
    runTask(
      goal: string,
      kind?: "browser" | "computer" | "research" | "auto",
      activity?: {
        onProgress: (event: {
          event: string;
          data?: unknown;
          taskId?: string;
          seq?: number;
        }) => void;
        onApproval: (waiting: boolean) => void;
      },
    ): Promise<ToolResult>;
    /** Wake-on-LAN, then wait for the PC to reconnect (RemotePC.wake). */
    wake?(): Promise<ToolResult>;
    /** The link is open and authorized now (RemotePC.isOnline). While it isn't, no PC
     *  task is offered and a picked PC agent works on the phone (agents.ts pcState). */
    online?(): boolean;
    /** The PC's read-only tools (remote/pcTools.ts PcToolsClient): `available` is empty
     *  until the user turns them on and a signed listing verifies. */
    tools?: {
      available(): readonly import("../../remote/pcTools").PcTool[];
      list(): Promise<ToolResult>;
      call(tool: string, argsText: string): Promise<ToolResult>;
    } | null;
    /** Phone and PC as one (remote/deviceLink.ts DeviceLinkClient, devices-v1): hand-offs
     *  and files over this link, and the PC's presence. */
    devices?: import("../../remote/deviceLink").DeviceLinkClient | null;
  } | null;
  /** The user's TV (network ADB, remote/tv.ts), or null when none is set up. */
  tv?: TvShell | null;
  /** The Cast device the user picked (remote/cast.ts), or null when none is. */
  castTv?: import("../../remote/cast").CastTv | null;
  /** The user's MCP servers (remote/mcp.ts McpClient); `palette` is empty until one is
   *  added and turned on. */
  mcp?: import("../../remote/mcp").McpDeps | null;
  /** Optional activity feed sink. Receives agent_* shaped events. */
  onAgentEvent?: (ev: { event: string; data?: Record<string, unknown> }) => void;
  /** JARVIS driving its OWN HUD: a `control_interface` action → the React layer
   *  (App.jsx's uiCommand effect) opens/closes panels, toggles mute, etc. */
  onUiCommand?: (cmd: string) => void;
  /** Fired whenever the primary LLM tier fails and a reply came from the fallback
   *  provider instead — surfaces a silent misconfiguration (wrong model/region,
   *  expired auth) that would otherwise look identical to a normal reply. */
  onFallback?: (msg: string) => void;
  /** Polled by a running `phone_task` so a HUD STOP button can interrupt it —
   *  mirrors the desktop's stop-control path, which the on-phone operator never had. */
  shouldStopPhoneTask?: () => boolean;
  /** The request's own STOP (ChatRequestContext.signal): model calls made for this
   *  request pass it on, so STOP cancels a call in flight instead of waiting it out. */
  signal?: AbortSignal;
  /** Asks the user, UP FRONT, to approve a phone task whose goal has an external
   *  side effect (send, share, post, call). It can only be asked before the task
   *  starts: afterwards JARVIS's UI is behind the app being driven. Without this
   *  hook such tasks are refused. R3 (payments, credentials, deletion, security)
   *  is never pre-approved — the native operator suspends at that step instead. */
  authorizePhoneAction?: (request: PhonePolicyRequest) => Promise<PhoneApprovalDecision>;
  /** Asks "which Priya?" when a name matches several people (comms.ts): a card with one
   *  button per person. Without it the lookup's "ambiguous" goes back to the model, which
   *  asks in chat. */
  askPhoneChoice?: (request: PhoneChoiceRequest) => Promise<PhoneChoiceAnswer>;
  /** Fires after EVERY dispatched action, whoever called it.
   *
   *  dispatch() has two callers — the HUD's own action buttons and the brain's tool
   *  loop — and everything cross-cutting used to be wired only to the first. So the
   *  activity log recorded button presses and nothing JARVIS did by voice, and a
   *  spoken "make the HUD red" persisted without re-rendering. Hanging those
   *  concerns here instead of on one call site is what stops that recurring. */
  onDispatched?: (spec: ActionSpec, result: ToolResult) => void;
  /** "provider/model" of the model that made this call, for the scorecard (proof.ts). Set
   *  by the turn loop; absent when no model chose it (a button, a direct command). */
  chosenBy?: string;
  /** A turn limited to these tools (a command from the paired PC: FROM_PC_TOOLS). The
   *  turn loop refuses any other call, advertised or not, before it is dispatched. */
  onlyTools?: ReadonlySet<string>;
  /** Set by dispatch() for `device_plan` alone: one step of the plan, run through this same
   *  chokepoint (availability, activity, its own approval), never around it. */
  dispatchStep?: (spec: ActionSpec, step: number) => Promise<ToolResult>;
}

/** One tool's execution, given its spec and the dispatcher's deps. */
export type Handler = (spec: ActionSpec, deps: DispatchDeps) => ToolResult | Promise<ToolResult>;

export function notReady(msg: string): ToolResult {
  return { ok: false, summary: msg, error: "not_implemented" };
}

/** What the HTTP info-tools need from the deps. */
export function httpCtxOf(deps: DispatchDeps): HttpToolCtx {
  return { config: deps.config, location: deps.location };
}
