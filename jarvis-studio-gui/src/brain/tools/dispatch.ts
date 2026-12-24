/**
 * Action dispatch — the single chokepoint that runs one ActionSpec and returns a
 * ToolResult. Port of `reference/python-backend-spec/actions/__init__.py:run_action`.
 *
 * Design rule (carried from Python): native function calls lower to an ActionSpec
 * (registry.toSpec) and arrive HERE. One path, one place to gate permissions, one
 * place that builds the truthful spoken confirmation.
 *
 * This file is the chokepoint (availability, activity, verification, observers) plus
 * the routing table from a spec's `type` to its handler. The handlers themselves live
 * in `./handlers/*.ts` by domain; they are only ever called from `dispatchInner` below
 * and are deliberately not re-exported — there is no second way to run a tool.
 *
 * The *mechanism* depends on the tool's disposition: HTTP tools call `./http`, native
 * tools call `../platform`, on-phone control calls the AccessibilityService operator,
 * remote tasks go over the wss:// link to the Windows backend, and local tools touch memory.
 */

import type { ActionSpec, ToolResult } from "../types";
import { agentResult } from "../results";
import { availabilityForSpec } from "./availability";
import { ASK_FOR_ACCESS } from "./definitions/workflow";
import {
  activityToolName,
  toolActivity,
  emitToolActivity,
  finishToolActivity,
  taskProgress,
} from "../toolActivity";
import { hasSideEffect, informationOnly } from "./operations";
import { noteMade } from "../remote/cast";
import { noteTool } from "../proof";
import { type DispatchDeps, type Handler, notReady } from "./handlers/shared";
import { approved } from "../operator/controller";
import * as agents from "./handlers/agents";
import * as comms from "./handlers/comms";
import * as device from "./handlers/device";
import * as devices from "./handlers/devices";
import * as files from "./handlers/files";
import * as info from "./handlers/info";
import * as iface from "./handlers/interface";
import * as mcp from "./handlers/mcp";
import * as memory from "./handlers/memory";
import * as pc from "./handlers/pc";
import * as phone from "./handlers/phone";
import * as schedule from "./handlers/schedule";
import * as tv from "./handlers/tv";

export type { DispatchDeps };

/**
 * Run one action and tell anyone who's listening that it happened.
 *
 * A thin wrapper rather than a notify call in each handler: there are ~50 of them,
 * and the whole point of `onDispatched` is that nobody has to remember to wire a new
 * one up.
 */
export async function dispatch(spec: ActionSpec, deps: DispatchDeps): Promise<ToolResult> {
  const activity = deps.toolActivity ?? toolActivity(activityToolName(spec), spec);
  const started = Date.now();
  let ran = false;
  let progressSequence = 0;
  // Time spent waiting for the user's answer isn't time the action took.
  let waited = 0;
  const answered = async <T>(answer: Promise<T>): Promise<T> => {
    const asked = Date.now();
    try {
      return await answer;
    } finally {
      waited += Date.now() - asked;
    }
  };
  emitToolActivity(deps.onToolActivity, activity, "queued");
  try {
    const access = deps.getToolAvailability
      ? availabilityForSpec(spec, await deps.getToolAvailability())
      : undefined;
    let result: ToolResult;
    if (deps.informationOnly && !informationOnly(spec)) {
      result = {
        ok: false,
        error: "blocked",
        summary: "Information-only consultation cannot change anything or call another helper.",
      };
    } else if (access && access.state !== "available") {
      result = {
        ok: false,
        error:
          access.state === "permission_required" ? "permission_required" : "capability_unavailable",
        summary: access.reason ?? "This tool is not available on this installation.",
        ...(access.state === "permission_required" ? { note: ASK_FOR_ACCESS } : {}),
      };
    } else {
      ran = true;
      emitToolActivity(deps.onToolActivity, activity, "running");
      result = await dispatchInner(spec, {
        ...deps,
        toolActivity: activity,
        onAgentEvent: (event) => {
          taskProgress(deps.onToolActivity, activity, event, ++progressSequence);
          try {
            deps.onAgentEvent?.(event);
          } catch {
            /* Observer only. */
          }
        },
        ...(deps.authorizePhoneAction
          ? {
              authorizePhoneAction: async (request) => {
                emitToolActivity(deps.onToolActivity, activity, "waiting_for_approval");
                const decision = await answered(deps.authorizePhoneAction!(request));
                if (approved(decision)) emitToolActivity(deps.onToolActivity, activity, "running");
                return decision;
              },
            }
          : {}),
        ...(deps.askPhoneChoice
          ? {
              askPhoneChoice: async (request) => {
                emitToolActivity(deps.onToolActivity, activity, "waiting_for_approval");
                const answer = await answered(deps.askPhoneChoice!(request));
                emitToolActivity(deps.onToolActivity, activity, "running");
                return answer;
              },
            }
          : {}),
      });
    }
    if (result.ok && result.verification) {
      const checked = agentResult(result, "", spec.type);
      if (!checked.ok)
        result = { ...result, ok: false, error: "unverified_success", summary: checked.summary };
    }
    const receipt = finishToolActivity(deps.onToolActivity, activity, result, started, ran);
    const ms = Date.now() - started - waited;
    noteTool(activity.tool, receipt.status, result, ms, deps.chosenBy);
    try {
      // "Put this on the TV" can mean the picture or media JARVIS just made (remote/cast.ts).
      noteMade(spec, result);
      deps.onDispatched?.(spec, result);
    } catch {
      /* Display observers must never fail the action they observe. */
    }
    return result;
  } catch (error) {
    emitToolActivity(
      deps.onToolActivity,
      activity,
      ran && hasSideEffect(spec) ? "unconfirmed" : ran ? "failed" : "not_run",
      {
        summary: "Execution ended without a confirmed result.",
        elapsedMs: Math.max(0, Date.now() - started),
      },
    );
    noteTool(
      activity.tool,
      ran && hasSideEffect(spec) ? "unverified" : "failed",
      { error: "crashed" },
      Date.now() - started - waited,
      deps.chosenBy,
    );
    throw error;
  }
}

/** Spec type → handler. A tool's call lowers to its spec type (registry.toSpec); the HUD's
 *  own buttons dispatch spec types directly (`system`, `power`, `agenda`, `record`). Looked
 *  up with `.get` so a spec type like "constructor" can't hit a prototype key. */
const ROUTES: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  ["check_action_outcome", agents.checkActionOutcome],
  ["request_tool_access", agents.requestToolAccess],
  ["read_agent_result", agents.readAgentResult],
  ["consult_agent", agents.consultAgent],
  ["artifact", agents.artifact],
  ["edit_artifact", agents.editArtifactTool],
  // HTTP info-tools (port from Python, pure network)
  ["weather", info.weather],
  ["news", info.news],
  ["search_web", info.searchWeb],
  ["read_webpage", info.readWebpage],
  ["places", info.places],
  ["directions", info.directions],
  ["qr_code", info.qrCode],
  ["generate_image", info.generateImage],
  ["time", info.time],
  ["day", info.day],
  // Location pin, HUD self-control and screen customisation
  ["set_location", iface.setLocationTool],
  ["ui", iface.ui],
  ["screen", iface.screen],
  // Native Android tools (Kotlin plugins) — one-step actions
  ["screenshot", device.screenshot],
  ["open_app", device.openApp],
  ["close_app", device.closeApp],
  ["open_url", device.openUrl],
  ["set_volume", device.setVolume],
  ["system", device.system],
  ["clipboard", device.clipboard],
  ["record", device.record],
  ["power", device.power],
  ["device", device.device],
  ["navigate", device.navigate],
  ["play_media", device.playMedia],
  ["notifications", device.notifications],
  ["missed", device.missed],
  ["log_forget", device.logForget],
  ["notification_act", device.notificationAct],
  // Files
  ["open_file", files.openFile],
  ["read_file", files.readFile],
  ["list_dir", files.listDir],
  // Brain-local stores
  ["remember", memory.remember],
  ["forget", memory.forget],
  ["playbook", memory.playbook],
  // Schedule / agenda / clock / reminders / routines
  ["schedule", schedule.schedule],
  ["agenda", schedule.schedule],
  ["clock", schedule.clock],
  ["reminder", schedule.reminder],
  ["routine", schedule.routine],
  ["intent", schedule.intent],
  ["mission", schedule.mission],
  ["timetable", schedule.timetable],
  // Messages and calls (approval-gated)
  ["message", comms.comm],
  ["call", comms.comm],
  // On-phone control (AccessibilityService operator)
  ["phone_task", phone.phoneTask],
  ["run_workflow", phone.runWorkflow],
  ["open_a11y_settings", phone.openA11ySettings],
  // Remote-control the PC
  ["pc_task", pc.pcTask],
  ["pc_tool", pc.pcTool],
  ["wake_pc", pc.wakePc],
  // The user's TV (network ADB)
  ["tv_control", tv.tvControl],
  // Phone, PC and TV as one (devices-v1)
  ["devices", devices.devicesTool],
  ["device_plan", devices.devicePlan],
  // The user's MCP servers (remote/mcp.ts)
  ["mcp_tool", mcp.mcpTool],
]);

/** The spec types that have a handler: names only, never another way to run one
 *  (registry.test.ts checks every tool lowers to one). */
export const ROUTED_TYPES: ReadonlySet<string> = new Set(ROUTES.keys());

/**
 * Run one action. Anything not routed returns ok:false with a clear message rather
 * than a fabricated success (the "says-it-did-but-didn't" guard).
 */
async function dispatchInner(spec: ActionSpec, deps: DispatchDeps): Promise<ToolResult> {
  const handler = ROUTES.get(spec.type);
  if (!handler) return notReady(`'${spec.type}' is not implemented in the scaffold yet.`);
  if (spec.type === "device_plan") {
    // A plan's steps come back through dispatch() itself, each its own activity row and
    // operation, so none of them goes around the chokepoint. A step is never a plan.
    const { toolActivity: _parent, ...rest } = deps;
    void _parent;
    return handler(spec, {
      ...deps,
      dispatchStep: (step, n) =>
        dispatch(step, {
          ...rest,
          dispatchStep: undefined,
          ...(deps.operationId ? { operationId: `${deps.operationId}_step${n}` } : {}),
        }),
    });
  }
  return handler(spec, deps);
}
