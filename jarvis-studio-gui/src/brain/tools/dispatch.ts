/**
 * Action dispatch — the single chokepoint that runs one ActionSpec and returns a
 * ToolResult. Port of `reference/python-backend-spec/actions/__init__.py:run_action`.
 *
 * Design rule (carried from Python): BOTH native function calls and text `[ACTION]`
 * tags lower to an ActionSpec (registry.toSpec) and arrive HERE. One path, one place
 * to gate permissions, one place that builds the truthful spoken confirmation.
 *
 * Routing is by the `type` of the spec, but the *mechanism* depends on the tool's
 * disposition: HTTP tools call `./http`, native tools call `../platform`, on-phone
 * control calls the AccessibilityService operator (Phase 2), remote tasks go over
 * the wss:// link to the Windows backend (Phase 3), and local tools touch memory.
 */

import type { ActionSpec, ToolResult } from "../types";
import { type BrainConfig, configReady } from "../config";
import { mediaNow, type Platform } from "../platform";
import type { MemoryStore } from "../memory/store";
import type { LocationService } from "./location";
import { agendaStartMillis, attachCalendarReceipt, runSchedule } from "../schedule/store";
import { parseReminderDetail } from "../schedule/reminderTime";
import {
  addRoutine,
  claimRoutine,
  describeRoutines,
  removeRoutine,
  timedRoutineNote,
} from "../schedule/routines";
import { addPlaybook, describePlaybooks, removePlaybook } from "../memory/playbooks";
import { applyScreenAction } from "../mobile/screenConfig";
import { benchFromNative } from "../ask";
import { usableRoutes } from "../routes";
import type {
  NativeRoute,
  PhoneApprovalDecision,
  PhonePolicyRequest,
} from "../operator/controller";
import { providerFor } from "../providers";
import * as quota from "../quota";
import * as http from "./http";
import type { HttpToolCtx } from "./http";
import { runTvControl, tvEnv, type TvShell } from "../remote/tv";
import { lookAtTv, runTvTask, type Sight } from "../remote/tvSight";
import { chatOverLadder } from "../ask";
import { makeArtifact } from "../artifacts";
import { agentMessage, PC_AGENT, type AgentMessage } from "../agents";
import type { AgentResult } from "../results";
import { agentResult } from "../results";
import type { WorkflowJournal } from "../workflow";
import { availabilityForSpec, type AvailabilityMap } from "./availability";
import { activityToolName, toolActivity, emitToolActivity, finishToolActivity,
  taskProgress, type ToolActivityContext, type ToolActivityObserver } from "../toolActivity";
import { hasSideEffect } from "./operations";

export function informationOnly(spec: ActionSpec): boolean {
  if (spec.type === "schedule") return ["get", "list", "show"].includes(String(spec.do ?? "get"));
  return [
    "read_agent_result",
    "weather",
    "news",
    "search_web",
    "read_webpage",
    "time",
    "day",
    "read_file",
    "list_dir",
  ].includes(spec.type);
}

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
  resumeRun?: import("../workflow").Workflow;
  verifyCompletion?: (
    task: string,
    results: AgentResult[],
    answer: string,
    onRouteEvent?: (event: import("../ask").RouteEvent) => void,
  ) => Promise<import("../completion").CompletionVerdict>;
  journal?: WorkflowJournal;
  readAgentResult?: (id: string) => AgentResult | undefined;
  consultAgent?: (agent: string, question: string, parent?: ToolActivityContext) => Promise<ToolResult>;
  informationOnly?: boolean;
  platform: Platform;
  memory: MemoryStore;
  /** Active brain config — gives the HTTP tools the user's keys + selected model. */
  config: BrainConfig;
  /** The user's location source for weather / places / "near me" search. */
  location: LocationService;
  /** Phase 3: a connected remote-PC link, or null when no PC is paired. */
  remote?: {
    runTask(goal: string, kind?: "browser" | "computer" | "research" | "auto", activity?: {
      onProgress: (event: { event: string; data?: unknown; taskId?: string; seq?: number }) => void;
      onApproval: (waiting: boolean) => void;
    }): Promise<ToolResult>;
    /** Wake-on-LAN, then wait for the PC to reconnect (RemotePC.wake). */
    wake?(): Promise<ToolResult>;
  } | null;
  /** The user's TV (network ADB, remote/tv.ts), or null when none is set up. */
  tv?: TvShell | null;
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
  /** Asks the user, UP FRONT, to approve a phone task whose goal has an external
   *  side effect (send, share, post, call). It can only be asked before the task
   *  starts: afterwards JARVIS's UI is behind the app being driven. Without this
   *  hook such tasks are refused. R3 (payments, credentials, deletion, security)
   *  is never pre-approved — the native operator suspends at that step instead. */
  authorizePhoneAction?: (request: PhonePolicyRequest) => Promise<PhoneApprovalDecision>;
  /** Fires after EVERY dispatched action, whoever called it.
   *
   *  dispatch() has two callers — the HUD's own action buttons and the brain's tool
   *  loop — and everything cross-cutting used to be wired only to the first. So the
   *  activity log recorded button presses and nothing JARVIS did by voice, and a
   *  spoken "make the HUD red" persisted without re-rendering. Hanging those
   *  concerns here instead of on one call site is what stops that recurring. */
  onDispatched?: (spec: ActionSpec, result: ToolResult) => void;
  /** A turn limited to these tools (a command from the paired PC: FROM_PC_TOOLS). The
   *  turn loop refuses any other call, advertised or not, before it is dispatched. */
  onlyTools?: ReadonlySet<string>;
}

/**
 * Run one action and tell anyone who's listening that it happened.
 *
 * A thin wrapper rather than a notify call in each branch: dispatchInner returns
 * from ~40 places, and the whole point of `onDispatched` is that nobody has to
 * remember to wire a new one up.
 */
export async function dispatch(spec: ActionSpec, deps: DispatchDeps): Promise<ToolResult> {
  const activity = deps.toolActivity ?? toolActivity(activityToolName(spec), spec);
  const started = Date.now();
  let ran = false;
  let progressSequence = 0;
  emitToolActivity(deps.onToolActivity, activity, "queued");
  try {
    const access = deps.getToolAvailability
      ? availabilityForSpec(spec, await deps.getToolAvailability()) : undefined;
    let result: ToolResult;
    if (deps.informationOnly && !informationOnly(spec)) {
      result = { ok: false, error: "blocked",
        summary: "Information-only consultation cannot change anything or call another helper." };
    } else if (access && access.state !== "available") {
      result = { ok: false, error: access.state === "permission_required" ? "permission_required" : "capability_unavailable",
        summary: access.reason ?? "This tool is not available on this installation." };
    } else {
      ran = true;
      emitToolActivity(deps.onToolActivity, activity, "running");
      result = await dispatchInner(spec, { ...deps, toolActivity: activity,
        onAgentEvent: (event) => {
          taskProgress(deps.onToolActivity, activity, event, ++progressSequence);
          try { deps.onAgentEvent?.(event); } catch { /* Observer only. */ }
        },
        ...(deps.authorizePhoneAction ? { authorizePhoneAction: async (request) => {
          emitToolActivity(deps.onToolActivity, activity, "waiting_for_approval");
          const decision = await deps.authorizePhoneAction!(request);
          if (decision !== "deny") emitToolActivity(deps.onToolActivity, activity, "running");
          return decision;
        } } : {}),
      });
    }
    if (result.ok && result.verification) {
      const checked = agentResult(result, "", spec.type);
      if (!checked.ok) result = { ...result, ok: false, error: "unverified_success", summary: checked.summary };
    }
    finishToolActivity(deps.onToolActivity, activity, result, started, ran);
    try { deps.onDispatched?.(spec, result); }
    catch { /* Display observers must never fail the action they observe. */ }
    return result;
  } catch (error) {
    emitToolActivity(deps.onToolActivity, activity, ran && hasSideEffect(spec) ? "unconfirmed" : ran ? "failed" : "not_run",
      { summary: "Execution ended without a confirmed result.", elapsedMs: Math.max(0, Date.now() - started) });
    throw error;
  }
}

/**
 * Run one action. TODO(phase-1+): fill the stubbed branches as each tool is ported.
 * Anything not yet implemented returns ok:false with a clear message rather than a
 * fabricated success (the "says-it-did-but-didn't" guard).
 */
async function dispatchInner(spec: ActionSpec, deps: DispatchDeps): Promise<ToolResult> {
  const { platform, memory, remote } = deps;
  const httpCtx: HttpToolCtx = { config: deps.config, location: deps.location };
  switch (spec.type) {
    case "check_action_outcome":
      return deps.reconcileActionOutcome
        ? deps.reconcileActionOutcome(String(spec.result_id ?? ""))
        : { ok: false, error: "native_outcome_unknown", summary: "No native receipt is available for this action. Check the phone before retrying." };
    case "request_tool_access":
      return platform.requestToolAccess
        ? platform.requestToolAccess(String(spec.tool ?? ""))
        : { ok: false, error: "capability_unavailable", summary: "Permission setup is available only in the Android app." };
    case "read_agent_result": {
      const result = deps.readAgentResult?.(String(spec.result_id ?? ""));
      return result
        ? {
            ok: true,
            summary: "Stored result found.",
            data: { findings: [JSON.stringify(result)] },
          }
        : { ok: false, summary: "No such result in this workflow." };
    }
    case "consult_agent":
      return deps.consultAgent
        ? deps.consultAgent(String(spec.agent ?? ""), String(spec.question ?? ""), deps.toolActivity)
        : { ok: false, error: "blocked", summary: "Consultation is unavailable in this request." };
    // ── HTTP info-tools (port from Python, pure network) ──
    case "weather":
      return http.getWeather(httpCtx);
    case "news":
      return http.getNews(String(spec.topic ?? ""));
    case "search_web":
      return http.webSearch(String(spec.query ?? ""), httpCtx);
    case "read_webpage":
      return http.readWebPage(String(spec.url ?? ""));
    case "places":
      return http.findPlaces(String(spec.query ?? ""), httpCtx);
    case "directions":
      return http.getDirections(String(spec.destination ?? ""), httpCtx);
    case "qr_code":
      return http.makeQrCode(String(spec.text ?? ""));
    case "generate_image":
      return http.generateImage(String(spec.prompt ?? ""), httpCtx);
    case "artifact":
      return makeArtifact(
        {
          kind: String(spec.kind ?? ""),
          title: String(spec.title ?? ""),
          request: String(spec.request ?? ""),
          language: String(spec.language ?? ""),
          editId: String(spec.edit_id ?? ""),
        },
        async (messages) => {
          const r = await chatOverLadder(messages, [], deps.config, deps.onFallback, {
            longWrite: true,
            timeoutMs: 150_000,
          });
          // A half page saved as "Made" would be a claim the result doesn't back (rule 3).
          if (r.cutOff) throw new Error("the model ran out of room before the end");
          return r.text ?? "";
        },
      );

    // ── Location pin (drives weather / places / "near me" search) ──
    case "set_location":
      return setLocation(deps.location, String(spec.do ?? "set"), String(spec.place ?? ""));

    // ── Native Android tools (Kotlin plugins) ──
    case "screenshot":
      return platform.screen.screenshot();
    case "open_app":
      return platform.apps.open(String(spec.target ?? ""));
    case "close_app":
      return platform.apps.close(String(spec.target ?? ""));
    case "open_url":
      return platform.apps.openUrl(String(spec.url ?? ""));
    case "open_file":
      return platform.apps.openSavedFile(String(spec.target ?? ""));
    case "set_volume":
      return platform.system.setVolume(Number(spec.level));
    case "system":
      return platform.system.control(String(spec.target ?? ""));
    case "clipboard":
      return platform.system.readClipboard();
    case "record":
      return platform.system.record(String(spec.media), String(spec.do));
    case "read_file":
      return platform.files.read(String(spec.path ?? ""));
    case "list_dir":
      return platform.files.list(String(spec.path ?? ""));

    // ── Brain-local tools (memory / time / chat) ──
    case "remember":
      // Pass the service-account JSON so the embedding actually gets written. The
      // read side (brain/index.ts:89 memory.facts) always passes it, so omitting it
      // here left the vector store permanently empty while every turn still paid an
      // embedding round-trip to search it.
      return memory.remember(String(spec.text ?? ""), deps.config.vertexServiceAccountJson);
    case "forget":
      return memory.forget(String(spec.text ?? ""));
    case "ui":
      return controlInterface(deps, String(spec.do ?? ""));

    // ── Schedule / agenda (local store, mirrored to the system calendar) ──
    // The local store stays the source of truth — the HUD panel reads it and it
    // works with no permissions. The calendar mirror is best-effort on top, so an
    // agenda add still succeeds (and says so honestly) when the calendar refuses.
    case "schedule":
    case "agenda": {
      const payload = { ...(spec as Record<string, unknown>) };
      const action = String(payload.do ?? payload.action ?? "get").toLowerCase();
      const mirroring = deps.config.calendarSync !== false;

      if (mirroring && (action === "add" || action === "set" || action === "create")) {
        const startMillis = agendaStartMillis(
          String(payload.day ?? "today"),
          String(payload.time ?? ""),
        );
        if (startMillis) {
          const ev = await platform.calendar.add(String(payload.task ?? ""), startMillis);
          if (ev.ok && ev.eventId) payload.calendarEventId = ev.eventId;
          const r = runSchedule(payload);
          if (ev.nativeOutcomeId) {
            const reference = ev.nativeOutcomeId;
            return { ok: false, error: "native_outcome_unknown", nativeOutcomeId: reference,
              summary: `${r.summary} The calendar write is unconfirmed; it may still complete.`,
              data: { completed: r.ok ? [r.summary] : [], remaining: ["Confirm the calendar write"] },
              reconcileOutcome: async () => {
                const actual = await platform.reconcileOutcome!(reference);
                const eventId = "eventId" in actual ? Number(actual.eventId) : 0;
                if (actual.ok && r.item && attachCalendarReceipt(String(payload.day ?? "today"), r.item, eventId))
                  return { ok: true, summary: `${r.summary} It's in your calendar too.` };
                return { ok: false, error: "native_outcome_unknown", nativeOutcomeId: reference,
                  summary: `${r.summary} (${actual.summary}) The calendar link still needs confirmation.` };
              },
            };
          }
          return {
            ok: r.ok,
            summary:
              ev.ok && ev.eventId
                ? `${r.summary} It's in your calendar too.`
                : `${r.summary} (${ev.summary})`,
          };
        }
      }

      const r = runSchedule(payload);
      if (mirroring && (action === "remove" || action === "delete") && r.item?.calendarEventId) {
        const removed = await platform.calendar.remove(r.item.calendarEventId);
        if (removed.nativeOutcomeId) {
          const reference = removed.nativeOutcomeId;
          return { ok: false, error: "native_outcome_unknown", nativeOutcomeId: reference,
            summary: `${r.summary} The calendar deletion is unconfirmed.`,
            reconcileOutcome: async () => {
              const actual = await platform.reconcileOutcome!(reference);
              return { ...actual, summary: `${r.summary} (${actual.summary})` };
            } };
        }
      }
      return { ok: r.ok, summary: r.summary };
    }

    // ── Clock: alarms and timers, set in the phone's REAL Clock app ─────────────
    case "clock": {
      const action = String(spec.do ?? "")
        .trim()
        .toLowerCase();
      const label = String(spec.label ?? "").trim();
      if (action === "timer") {
        const seconds = Number(spec.seconds ?? 0);
        if (!Number.isFinite(seconds) || seconds <= 0) {
          return { ok: false, summary: "How long should that timer run, sir?" };
        }
        return platform.clock.setTimer(Math.round(seconds), label);
      }
      if (action === "alarm") {
        const hour = Number(spec.hour ?? -1);
        const minute = Number(spec.minute ?? 0);
        if (!Number.isInteger(hour) || hour < 0 || hour > 23 ||
            !Number.isInteger(minute) || minute < 0 || minute > 59) {
          return { ok: false, summary: "What time should I set that alarm for, sir?" };
        }
        return platform.clock.setAlarm(hour, minute, label, String(spec.days ?? ""));
      }
      if (action === "show_alarms") return platform.clock.showAlarms();
      if (action === "show_timers") return platform.clock.showTimers();
      if (action === "dismiss_timer") return platform.clock.dismissTimer();
      return { ok: false, summary: `I don't know the clock action '${action}'.` };
    }

    // ── Reminders — a real Clock alarm, plus an entry on the agenda ─────────────
    // Not an in-app notification: a reminder the user can't see or edit in their
    // Clock, and that dies on reboot, is worse than no reminder. The Clock owns
    // every time-based thing JARVIS sets.
    case "reminder": {
      const text = String(spec.text ?? "").trim();
      const when = String(spec.when ?? "").trim();
      if (!text) return { ok: false, summary: "What should I remind you about?" };
      const parsed = parseReminderDetail(when);
      // Store the RESOLVED clock time on the agenda, not the raw phrase — "in 2
      // minutes" left verbatim is meaningless once that moment has passed, and the
      // Agenda panel sorts/compares this field as an HH:MM clock time anyway.
      const at = parsed ? new Date(parsed.atMillis) : null;
      const agenda = runSchedule({
        do: "add",
        day: "today",
        time: at ? at.toTimeString().slice(0, 5) : when,
        task: `Reminder: ${text}`,
      });
      if (!parsed || !at) {
        // Couldn't resolve a concrete time — still on the agenda, but honest that
        // nothing will actually go off.
        return {
          ok: false,
          error: "unverified_reminder",
          data: { completed: agenda.ok ? [agenda.summary] : [], remaining: ["Set a reminder at a valid time"] },
          summary: `${agenda.summary} I couldn't work out exactly when though, so nothing will go off — check the agenda.`,
        };
      }
      // A countdown is a TIMER, a time of day is an ALARM. Forcing "in 30 seconds"
      // through an alarm drops the seconds and lands on a minute that has already
      // started, which the Clock then schedules for tomorrow.
      const fired = parsed.relative
        ? await platform.clock.setTimer(parsed.seconds, text)
        : await platform.clock.setAlarm(at.getHours(), at.getMinutes(), text);
      const kind = parsed.relative ? "timer" : "clock alarm";
      if (fired.nativeOutcomeId) {
        const reference = fired.nativeOutcomeId;
        return { ok: false, error: "native_outcome_unknown", nativeOutcomeId: reference,
          summary: `${agenda.summary} (${fired.summary})`,
          data: { completed: agenda.ok ? [agenda.summary] : [], remaining: [`Confirm the ${kind}`] },
          reconcileOutcome: async () => {
            const actual = await platform.reconcileOutcome!(reference);
            const checked = agentResult(actual, "", "clock");
            return { ...actual, ok: agenda.ok && checked.ok,
              error: checked.ok ? undefined : "native_outcome_unknown",
              summary: `${agenda.summary} (${checked.summary})` };
          },
        };
      }
      const clockVerified = fired.ok && fired.verification?.status !== "unverified";
      return clockVerified
        ? { ok: agenda.ok, summary: `${agenda.summary} I've set a ${kind} for it too.` }
        : {
            ok: false,
            error: "unverified_reminder",
            summary: `${agenda.summary} (${fired.summary})`,
            data: { completed: agenda.ok ? [agenda.summary] : [], remaining: [`Confirm the ${kind}`] },
          };
    }

    // ── HUD screen customisation (local config) ──
    case "screen": {
      const r = applyScreenAction(
        String(spec.do ?? "get"),
        String(spec.value ?? ""),
        String(spec.panel ?? ""),
        String(spec.direction ?? ""),
      );
      return { ok: r.ok, summary: r.summary, data: r.config };
    }

    // ── Power menu (desktop) → device settings on Android ──
    case "power": {
      const cmd = String(spec.command ?? spec.target ?? "").toLowerCase();
      if (cmd.includes("sleep") || cmd.includes("hibernate")) {
        return {
          ok: false,
          summary:
            "Sleep and hibernate aren't available on Android — try locking the screen manually.",
        };
      }
      if (cmd.includes("shutdown") || cmd.includes("restart") || cmd.includes("logoff")) {
        return {
          ok: false,
          summary: "Power off and restart aren't available from the app on Android.",
        };
      }
      if (cmd.includes("lock")) return platform.direct.device({ action: "lock_screen" });
      return platform.system.control(cmd || "settings");
    }

    // ── One-step Android actions (DirectActions.kt) — no operator loop ──
    case "device": {
      const action = String(spec.do ?? "")
        .trim()
        .toLowerCase();
      // Brightness: an omitted level means "auto", never a silent 0%.
      const raw = spec.value;
      const value =
        action === "brightness" && (raw === undefined || raw === null || raw === "")
          ? -1
          : Number(raw ?? 0);
      return platform.direct.device({ action, value: Number.isFinite(value) ? value : 0 });
    }
    case "navigate": {
      const destination = String(spec.destination ?? "").trim();
      if (!destination) return { ok: false, summary: "Where to, sir?" };
      return platform.direct.device({
        action: "navigate",
        query: destination,
        mode: String(spec.mode ?? ""),
      });
    }
    case "play_media": {
      const query = String(spec.query ?? "").trim();
      if (!query) return { ok: false, summary: "What should I play, sir?" };
      const app = String(spec.app ?? "");
      const result = await platform.direct.device({ action: "play", query, app });
      if (
        result.error !== "not_playing" ||
        deps.shouldStopPhoneTask?.() ||
        (deps.onlyTools && !deps.onlyTools.has("phone_task"))
      )
        return result;
      // Spotify may accept playFromSearch yet stay paused. Continue the SAME
      // requested play action through the existing native operator, not a blind
      // media-play key that could resume the old track and claim the new query.
      return runPhone(
        deps,
        `Play the requested media ${JSON.stringify(query)} in ${app || "the installed music app"}. ` +
          "Use the app's search and select a matching result. Verify actual playback and its title; resuming an unrelated old track does not complete this request.",
      );
    }
    case "message":
    case "call":
      return runComm(deps, spec);
    case "notifications":
      return platform.direct.readNotifications(String(spec.app ?? ""), String(spec.from ?? ""));

    case "time":
      // Spoken: "It's 10:41 PM", not "10:41:23 PM".
      return {
        ok: true,
        summary: `It's ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`,
      };
    case "day":
      return {
        ok: true,
        summary: `Today is ${new Date().toLocaleDateString(undefined, {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
        })}.`,
      };

    // ── On-phone control (Phase 2 — AccessibilityService operator) ──
    case "phone_task":
      return runPhone(deps, String(spec.goal ?? ""), spec.stayInApp === true);
    case "open_a11y_settings":
      return deps.platform.openAccessibilitySettings();

    // ── Remote-control the PC (Phase 3) ──
    case "pc_task": {
      if (!remote) return { ok: false, summary: "No PC is paired yet." };
      // "research" only comes from the agent row (agents.ts); the model picks the two.
      const kind = spec.kind === "computer" || spec.kind === "research" || spec.kind === "auto" ? spec.kind : "browser";
      const goal = String(spec.goal ?? "");
      // The chat shows the hand-off: a picked PC agent gets the request ("handover", and
      // its result is the reply); the phone's turn asking one mid-turn gets its answer.
      const say = (m: AgentMessage) =>
        deps.onAgentEvent?.({ event: "agent_message", data: { ...m } });
      const pcAgent = PC_AGENT[kind === "auto" ? "computer" : kind]!;
      say(agentMessage("phone", pcAgent, spec.picked ? "handover" : "ask", goal));
      let sequence = 0;
      const res = await remote.runTask(goal, kind, {
        onProgress: (event) => taskProgress(deps.onToolActivity, deps.toolActivity!, event, ++sequence),
        onApproval: (waiting) => emitToolActivity(deps.onToolActivity, deps.toolActivity!, waiting ? "waiting_for_approval" : "running"),
      });
      if (!spec.picked) {
        const found = (res.data as { findings?: unknown[] } | undefined)?.findings ?? [];
        say(agentMessage(pcAgent, "phone", "answer", res.summary, found));
      }
      return res;
    }
    case "wake_pc":
      if (!remote) return { ok: false, summary: "No PC is paired yet." };
      if (!remote.wake) return { ok: false, summary: "Waking the PC isn't available here." };
      return remote.wake();

    // ── The user's TV (network ADB) ──
    case "tv_control":
      if (!deps.tv) {
        return { ok: false, summary: "No TV is set up yet — add it under Remote PC & TV, sir." };
      }
      if (spec.do === "look" || spec.do === "task") {
        return tvBySight(deps, deps.tv, String(spec.do), String(spec.target ?? ""));
      }
      return runTvControl(
        deps.tv,
        String(spec.do ?? ""),
        String(spec.target ?? ""),
        String(spec.app ?? "netflix"),
        tvEnv(httpCtx, {
          phoneMedia: mediaNow,
          pausePhone: async () =>
            Boolean((await deps.platform.direct?.device({ action: "media_pause" }))?.ok),
        }),
        { season: Number(spec.season) || 0, episode: Number(spec.episode) || 0 },
      );

    // ── Routines — saved steps, run as an ordinary brain turn (see schedule/routines.ts).
    // "run" doesn't execute anything here: it returns the steps for the model to carry
    // out through the normal tools, so each one still reports its own real result. ──
    case "routine": {
      switch (String(spec.do ?? "list").toLowerCase()) {
        case "add": {
          const res = addRoutine({
            name: String(spec.name ?? ""),
            prompt: String(spec.prompt ?? ""),
            time: String(spec.time ?? ""),
            days: String(spec.days ?? ""),
          });
          // When it'll run comes from the native scheduler's real reply, not a promise.
          return res.ok && res.routine?.time
            ? { ...res, summary: `${res.summary} ${await timedRoutineNote(res.routine)}` }
            : res;
        }
        case "remove":
          return removeRoutine(String(spec.match ?? spec.name ?? ""));
        case "run":
          return claimRoutine(String(spec.match ?? spec.name ?? ""));
        default:
          return describeRoutines();
      }
    }

    // ── Playbooks — raw model/user prose is a disabled reference only. Promotion
    // is available solely to trusted deterministic receipt producers, never this tool. ──
    case "playbook": {
      const doAction = String(spec.do ?? "list").toLowerCase();
      if (doAction === "add") {
        return addPlaybook(
          String(spec.name ?? ""),
          String(spec.steps ?? ""),
          String(spec.triggers ?? ""),
        );
      }
      if (doAction === "remove") {
        return removePlaybook(String(spec.name ?? spec.query ?? ""));
      }
      return describePlaybooks();
    }

    default:
      return notReady(`'${spec.type}' is not implemented in the scaffold yet.`);
  }
}

function notReady(msg: string): ToolResult {
  return { ok: false, summary: msg, error: "not_implemented" };
}

/**
 * A message or a call, in one step instead of a phone_task. Native looks the person
 * up first; the user approves exactly that person, number and text (a send can't be
 * taken back, and a web page or message the model read could have asked for it —
 * SECURITY M1); only then does native send to the approved number.
 */
async function runComm(deps: DispatchDeps, spec: ActionSpec): Promise<ToolResult> {
  const calling = spec.type === "call";
  const to = String(spec.to ?? "").trim();
  const text = String(spec.text ?? "").trim();
  if (!to)
    return {
      ok: false,
      summary: calling ? "Who should I call, sir?" : "Who should I message, sir?",
    };
  if (!calling && !text) return { ok: false, summary: "What should the message say, sir?" };

  const direct = deps.platform.direct;
  const app = calling
    ? spec.app === "whatsapp"
      ? "whatsapp"
      : "phone"
    : String(spec.app ?? "whatsapp");
  const video = calling && app === "whatsapp" && spec.video === true;
  const found = await direct.resolveContact(to, app);
  if (!found.ok) return { ok: false, summary: found.summary, error: found.error };
  const target = found.target;

  const who =
    target.number && target.number !== target.name
      ? `${target.name} (${target.number})`
      : target.name;
  const where = calling && app === "phone" ? "" : ` on ${COMM_APP_LABEL[target.app] ?? target.app}`;
  if (!deps.authorizePhoneAction) {
    return {
      ok: false,
      summary:
        "I can't send messages or place calls without asking you first, and I have no way to ask here.",
      error: "approval_unavailable",
    };
  }
  const decision = await deps.authorizePhoneAction({
    taskId: `${spec.type}_${Date.now()}`,
    risk: "R2",
    action: calling ? "call" : "message",
    target: `${who}${where}`,
    reason: calling
      ? `${video ? "video call" : "call"} ${who}${where}`
      : `send “${text.slice(0, 200)}” to ${who}${where}`,
    ...(calling ? {} : { text }),
    untrustedScreenText: "",
  });
  if (decision === "deny") {
    return {
      ok: false,
      summary: `I didn't ${calling ? "call" : "send"} that, sir — you didn't approve it.`,
      error: "approval_denied",
    };
  }
  return calling ? direct.call(target, video) : direct.message(target, text);
}

const COMM_APP_LABEL: Record<string, string> = { whatsapp: "WhatsApp", sms: "SMS" };

/**
 * JARVIS controlling its OWN interface. Unlike phone_task (which drives OTHER apps
 * through the accessibility service — and can barely see JARVIS's own canvas HUD),
 * this speaks directly to the React layer: `deps.onUiCommand` hands the action to
 * App.jsx's uiCommand effect, which owns every panel/toggle. No a11y, no screenshots.
 */
function controlInterface(deps: DispatchDeps, action: string): ToolResult {
  const cmd = action.trim().toLowerCase();
  if (!cmd) return { ok: false, summary: "Which part of the interface, sir?" };
  if (!deps.onUiCommand) {
    return notReady("I can't reach my own interface controls right now, sir.");
  }
  deps.onUiCommand(cmd);
  return { ok: true, summary: UI_CONFIRM[cmd] ?? "Done, sir." };
}

/** Truthful spoken confirmation per self-control action. */
const UI_CONFIRM: Record<string, string> = {
  open_chat: "Opened the conversation log, sir.",
  close_chat: "Closed the conversation log.",
  open_settings: "Opened Settings, sir.",
  close_settings: "Closed Settings.",
  open_activity: "Opened Agent Activity, sir.",
  close_activity: "Closed Agent Activity.",
  open_customize: "Opened the home-screen customiser, sir.",
  close_customize: "Closed the customiser.",
  open_remote: "Opened the Remote PC & TV screen, sir.",
  close_remote: "Closed the Remote PC & TV screen.",
  listen: "Listening, sir.",
  stop_speaking: "Stopped.",
  mute: "Muted — I'll show replies as text, sir.",
  unmute: "Unmuted, sir.",
  conversation_mode_on: "Conversation mode on — I'll keep it brief, sir.",
  conversation_mode_off: "Conversation mode off, sir.",
  new_conversation: "Started a fresh conversation, sir.",
  clear_chat: "Cleared the conversation, sir.",
  expand_all: "Expanded every panel, sir.",
  collapse_all: "Minimised every panel, sir.",
};

/** How often the brain polls the native operator. Only matters while this WebView is
 *  awake — the task itself runs natively either way. */
const OPERATOR_POLL_MS = 500;
/** Consecutive failed status reads before giving up on a task we can't see. */
const OPERATOR_POLL_FAILURES = 20;
/** Journal deadline: the operator's hard wall-clock ceiling plus headroom. The
 *  journal rejects every checkpoint past it, so the old soft 180s deadline here
 *  silently capped the operator's adaptive time extensions. */
const OPERATOR_JOURNAL_DEADLINE_MS = 450_000;

const A11Y_OFF_SUMMARY =
  "I can't control your phone yet, sir — I don't have Accessibility access, so I can't " +
  "see or touch the screen, and I haven't done anything. Turn on “JARVIS” in " +
  "Settings ▸ Accessibility ▸ Installed apps, then ask me again.";

/** isEnabled() passed (the switch is on in Settings) but native has no bound
 *  service: Android stopped it after the app crashed or was force-stopped, and
 *  won't rebind until the switch is cycled. "Turn it on" would confuse — it IS on. */
const A11Y_STALE_SUMMARY =
  "I can't control your phone right now, sir, and I haven't done anything. JARVIS's " +
  "Accessibility switch is on, but Android has stopped the service (it does that after " +
  "the app crashes or is force-stopped). Turn “JARVIS” off and on again in Settings ▸ " +
  "Accessibility ▸ Installed apps, then ask me again.";

/**
 * The model routes the native operator may use, best first, each resolved to a
 * concrete URL + auth by its provider. Same ladder as a chat turn, in the "dumb"
 * class under Auto: one small JSON command per step is mechanical work.
 */
async function operatorRoutes(cfg: BrainConfig): Promise<NativeRoute[]> {
  const out: NativeRoute[] = [];
  for (const r of usableRoutes(cfg, "dumb", false)) {
    try {
      const w = await providerFor(cfg, r.provider).wire(r);
      out.push({ provider: r.provider, keyIndex: r.keyIndex, ...w });
    } catch {
      // A missing key or a failed Vertex token just drops this route.
    }
  }
  return out;
}

/**
 * Run a whole on-phone task. The loop runs NATIVELY (OperatorCore.kt): a phone task
 * drives some other app, and a hidden WebView is paused ~60s after it leaves the
 * foreground, so this only starts the task and relays its progress. If this WebView
 * is paused mid-task, the task still finishes; the result is waiting when it wakes,
 * and a notification tells the user in the meantime.
 */
async function runPhone(deps: DispatchDeps, goal: string, stayInApp = false): Promise<ToolResult> {
  const g = goal.trim();
  if (!g) return { ok: false, summary: "What should I do on the phone, sir?" };
  if (!configReady(deps.config)) {
    return {
      ok: false,
      summary: "I need an API key first — set one in Settings.",
      error: "no_key",
    };
  }
  const phone = deps.platform.phone;
  if (!(await phone.isEnabled())) {
    // Take the user straight to the switch they need rather than leaving it to the
    // model to (maybe) call open_a11y_settings afterwards.
    await deps.platform.openAccessibilitySettings().catch(() => {});
    return { ok: false, summary: A11Y_OFF_SUMMARY, error: "accessibility_disabled" };
  }
  const routes = await operatorRoutes(deps.config);
  if (!routes.length) {
    return { ok: false, summary: quota.exhaustedMessage(), error: "rate_limited" };
  }

  const id = deps.operationId
    ? `phone_${deps.operationId.replace(/[^a-zA-Z0-9_-]/g, "_")}`
    : `phone_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  deps.onAgentEvent?.({ event: "agent_task", data: { id, kind: "phone", goal: g } });
  const end = (result: ToolResult, stopped = false): ToolResult => {
    deps.onAgentEvent?.({
      event: "agent_task_end",
      data: { id, ok: result.ok, summary: result.summary, stopped },
    });
    return result;
  };

  const begun = phone.beginTask
    ? await phone.beginTask({
        taskId: id,
        idempotencyKey: id,
        goal: g,
        deadlineAtMs: Date.now() + OPERATOR_JOURNAL_DEADLINE_MS,
        risk: "", // Kotlin classifies — one classifier for journal and policy alike
        capabilityProfileJson: JSON.stringify({
          version: 1,
          capabilities: ["android.accessibility", "android.intents"],
        }),
        typedPlanJson: JSON.stringify({
          version: 1,
          strategy: "observe-plan-act-verify",
          steps: [],
        }),
      })
    : { ok: false, summary: "The native task journal is unavailable." };
  if (!begun.ok) {
    return end({
      ok: false,
      summary: `I couldn't start a durable phone task: ${begun.summary}`,
      error: "task_journal_unavailable",
    });
  }
  const taskId = String((begun.data as { taskId?: string } | undefined)?.taskId || id);
  const giveUp = async (result: ToolResult): Promise<ToolResult> => {
    await phone.finishTask?.(taskId, "failed", result.summary).catch(() => undefined);
    return end(result);
  };

  // ── Consent is taken UP FRONT, not mid-task ────────────────────────────────
  // From the moment the task starts, JARVIS's own UI is behind WhatsApp/Chrome/…,
  // so a mid-task prompt is a question nobody sees. Native decides whether the goal
  // needs it (an external side effect — send, share, post, call); we ask now, while
  // the user is still looking at JARVIS and has just said what they want.
  const routesJson = JSON.stringify(routes);
  let started = await phone.operatorStart({
    taskId,
    goal: g,
    consent: false,
    routesJson,
    stayInApp,
  });
  if (started.needsConsent) {
    const decision = deps.authorizePhoneAction
      ? await deps.authorizePhoneAction({
          taskId,
          risk: "R2",
          action: "task",
          target: g.slice(0, 240),
          reason: `run this on your phone: ${g.slice(0, 160)}`,
          untrustedScreenText: "",
        })
      : "deny";
    if (decision === "deny") {
      return giveUp({
        ok: false,
        summary: "I didn't run that, sir — you didn't approve it.",
        error: "approval_denied",
      });
    }
    started = await phone.operatorStart({ taskId, goal: g, consent: true, routesJson, stayInApp });
  }
  // A lost start acknowledgement must not mark a potentially running task failed.
  // Poll the existing task identity; never submit a second operator_start.
  if (!started.ok && started.error !== "native_outcome_unknown") {
    if (started.error === "accessibility_disabled") {
      await deps.platform.openAccessibilitySettings().catch(() => {});
      return giveUp({ ok: false, summary: A11Y_STALE_SUMMARY, error: "accessibility_disabled" });
    }
    return giveUp({
      ok: false,
      summary: `I couldn't start that on the phone: ${started.summary}`,
      error: started.error || "operator_start_failed",
    });
  }

  // ── Relay progress until the native task finishes ─────────────────────────
  let since = 0;
  let misses = 0;
  let stopSent = false;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, OPERATOR_POLL_MS));
    if (!stopSent && deps.shouldStopPhoneTask?.()) {
      stopSent = true; // the native loop checks the journal before every action
      await phone.cancelTask?.(taskId).catch(() => undefined);
    }
    const st = await phone.operatorStatus(taskId, since);
    if (!st.ok) {
      // The process (and the native run registry) can die with the task mid-flight;
      // the journal then records it as suspended. Don't spin forever on a ghost.
      if (++misses >= OPERATOR_POLL_FAILURES) {
        return end({
          ok: false,
          summary:
            "I lost track of that phone task, sir — it may have been interrupted. " +
            "Please check the screen before asking again.",
          error: "operator_lost",
          nativeOutcomeId: `operator:${taskId}`,
          data: { acted: true }, // unknown, so assume it did: the next-turn retry is the user's call
        });
      }
      continue;
    }
    misses = 0;
    for (const [index, s] of (st.steps ?? []).entries()) {
      deps.onAgentEvent?.({ event: "agent_step", data: { id, line: s.line, ok: s.ok, stepSeq: since + index + 1 } });
    }
    since += st.steps?.length ?? 0;
    if (!st.done || !st.result) continue;

    for (const b of st.benched ?? []) benchFromNative(b);
    const r = st.result;
    const result: ToolResult = {
      ok: r.ok,
      summary: r.summary,
      ...(r.error ? { error: r.error } : {}),
      ...(r.needsApproval ? { needsApproval: true } : {}),
      data: {
        findings: r.findings,
        verificationReceipt: r.verificationReceipt,
        acted: r.acted === true,
      },
    };
    if (result.error === "accessibility_disabled") {
      await deps.platform.openAccessibilitySettings().catch(() => {});
    }
    return end(result, !r.ok && r.error === "cancelled");
  }
}

/** tv_control look / task (remote/tvSight.ts): the vision call goes over the route
 *  ladder with the screenshot attached, which keeps it to models that can see it. A
 *  task shows in the activity feed like a phone task, and STOP ends it. */
async function tvBySight(
  deps: DispatchDeps,
  tv: TvShell,
  action: string,
  target: string,
): Promise<ToolResult> {
  const sight: Sight = {
    see: async (system, prompt, image) => {
      try {
        const r = await chatOverLadder(
          [
            { role: "system", content: system },
            { role: "user", content: prompt, ...(image ? { images: [image] } : {}) },
          ],
          [],
          deps.config,
          deps.onFallback,
          { disableThinking: true },
        );
        return r.text ?? "";
      } catch {
        return "";
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    shouldStop: () => deps.shouldStopPhoneTask?.() === true,
  };
  if (action === "look") return lookAtTv(tv, target, sight);
  const id = `tv_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  deps.onAgentEvent?.({ event: "agent_task", data: { id, kind: "tv", goal: target } });
  sight.onStep = (line, ok) => deps.onAgentEvent?.({ event: "agent_step", data: { id, line, ok } });
  sight.onShot = (image) =>
    deps.onAgentEvent?.({
      event: "agent_shot",
      data: { id, image: `data:image/jpeg;base64,${image}` },
    });
  const result = await runTvTask(tv, target, sight);
  deps.onAgentEvent?.({
    event: "agent_task_end",
    data: { id, ok: result.ok, summary: result.summary, stopped: result.error === "cancelled" },
  });
  return result;
}

/** Pin or clear the user's location (the `set_my_location` tool). */
async function setLocation(
  location: LocationService,
  action: string,
  place: string,
): Promise<ToolResult> {
  if (action === "clear") {
    location.clearPinned();
    return { ok: true, summary: "Cleared your pinned location — I'll auto-detect it again, sir." };
  }
  const p = place.trim();
  if (!p) return { ok: false, summary: "Which place should I pin, sir?" };
  location.setPinned(p);
  // Confirm it resolves so we don't silently pin an un-geocodable name.
  const coords = await location.coords();
  if (!coords) {
    location.clearPinned();
    return { ok: false, summary: `I couldn't find “${p}” on the map, sir.` };
  }
  return { ok: true, summary: `Pinned your location to ${coords.place || p}, sir.` };
}
