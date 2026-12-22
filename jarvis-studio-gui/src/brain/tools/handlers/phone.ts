/**
 * Handlers for on-phone control: `phone_task` (the native operator loop, started and
 * polled from here) and the accessibility-settings shortcut. `runPhone` is also the
 * fallback `play_media` hands off to (device.ts).
 */

import type { ToolResult } from "../../types";
import { configReady } from "../../config";
import { benchFromNative } from "../../ask";
import { nativeRoutes } from "../../operator/nativeRoutes";
import { atlasEnabled } from "../../memory/atlas";
import { operatorNotes } from "../../proof";
import * as quota from "../../quota";
import type { DispatchDeps, Handler } from "./shared";
import {
  PHONE_CONSEQUENCES,
  type PhoneConsequence,
  UNANSWERED,
  approved,
} from "../../operator/controller";
import { replayWorkflow } from "../../memory/demonstration";
// Journal deadline: consent wait + the operator's hard ceiling + its completion check
// (operator/limits.ts). The journal rejects every checkpoint past it, so a short one
// silently capped the operator's time extensions, then rejected finished tasks.
import { OPERATOR_JOURNAL_DEADLINE_MS } from "../../operator/limits";

export const phoneTask: Handler = (spec, deps) =>
  runPhone(deps, String(spec.goal ?? ""), String(spec.consequence ?? ""), spec.stayInApp === true);

/** A workflow the user taught by demonstration, promoted after three verified replays
 *  (memory/demonstration.ts). Success here means every recorded postcondition held. */
export const runWorkflow: Handler = async (spec, deps) => {
  let params: Record<string, string>;
  try {
    const parsed: unknown = JSON.parse(String(spec.parameters ?? "{}") || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("not an object");
    params = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]));
  } catch {
    return { ok: false, summary: "The parameters must be a JSON object of name → value." };
  }
  const out = await replayWorkflow(String(spec.workflow_id ?? ""), params, {
    mode: "promoted",
    shouldStop: () => deps.signal?.aborted === true,
    // A step that no longer matches is worked out again with the same model routes a
    // phone task would use (App Atlas self-healing; only when its switch is on).
    routesJson: atlasEnabled() ? JSON.stringify(await nativeRoutes(deps.config)) : "",
  });
  return {
    ok: out.ok,
    summary: out.summary,
    // Nothing happened that the user asked for: a learned skill's request goes on to a
    // model turn (requests/directPaths.ts `atlasTurn`), the operator the slow way.
    ...(out.fallback ? { error: "workflow_fallback" } : {}),
    ...(out.brink ? { brink: out.brink } : {}),
    // Unknown, not failed: the turn must not send the same thing another way.
    ...(out.acted ? { data: { acted: true } } : {}),
    ...(out.ok
      ? {
          verification: {
            status: "verified" as const,
            method: "workflow_postconditions",
            ...out.proof,
          },
        }
      : {}),
  };
};

export const openA11ySettings: Handler = (_spec, deps) => deps.platform.openAccessibilitySettings();

/** How often the brain polls the native operator. Only matters while this WebView is
 *  awake — the task itself runs natively either way. */
const OPERATOR_POLL_MS = 500;
/**
 * Wait one poll interval, or less: native publishes a task's result and then brings JARVIS
 * forward (NativeOperator.kt), so this WebView becoming visible is the cue to look at once.
 * Until then a hidden page's timers are throttled, and the answer came about half a second
 * after foregrounding (measured 2026-09-23). Only a hint: the poll below is still what
 * reads the result (rule 4), and a wake with nothing new just polls one step early.
 */
function pollPause(ms: number): Promise<void> {
  const doc = typeof document === "undefined" ? undefined : document;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      doc?.removeEventListener("visibilitychange", onVisible);
      resolve();
    };
    const onVisible = () => {
      if (doc?.visibilityState === "visible") done();
    };
    const timer = setTimeout(done, ms);
    doc?.addEventListener("visibilitychange", onVisible);
  });
}
/** Consecutive failed status reads before giving up on a task we can't see. */
const OPERATOR_POLL_FAILURES = 20;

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
 * Run a whole on-phone task. The loop runs NATIVELY (OperatorCore.kt): a phone task
 * drives some other app, and a hidden WebView is paused ~60s after it leaves the
 * foreground, so this only starts the task and relays its progress. If this WebView
 * is paused mid-task, the task still finishes; the result is waiting when it wakes,
 * and a notification tells the user in the meantime.
 */
export async function runPhone(
  deps: DispatchDeps,
  goal: string,
  /** The declared consequence (PHONE_CONSEQUENCES); anything else makes native ask first. */
  consequence: string,
  stayInApp = false,
): Promise<ToolResult> {
  const declared: PhoneConsequence | "" = (PHONE_CONSEQUENCES as readonly string[]).includes(
    consequence,
  )
    ? (consequence as PhoneConsequence)
    : "";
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
  const routes = await nativeRoutes(deps.config, g);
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
        consequence: declared,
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
  const notes = operatorNotes();
  const lessonsJson = notes.length ? JSON.stringify(notes) : "";
  let started = await phone.operatorStart({
    taskId,
    goal: g,
    consent: false,
    consequence: declared,
    routesJson,
    stayInApp,
    lessonsJson,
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
    if (!approved(decision)) {
      return giveUp(
        decision === "unanswered"
          ? {
              ok: false,
              summary: `I didn't run that, sir — ${UNANSWERED}`,
              error: "approval_unanswered",
            }
          : {
              ok: false,
              summary: "I didn't run that, sir — you didn't approve it.",
              error: "approval_denied",
            },
      );
    }
    started = await phone.operatorStart({
      taskId,
      goal: g,
      consent: true,
      consequence: declared,
      routesJson,
      stayInApp,
      lessonsJson,
    });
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
  let planSent = "";
  for (;;) {
    await pollPause(OPERATOR_POLL_MS);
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
      deps.onAgentEvent?.({
        event: "agent_step",
        data: { id, line: s.line, ok: s.ok, kind: s.kind, stepSeq: since + index + 1 },
      });
    }
    since += st.steps?.length ?? 0;
    // The task card shows the model's plan (MASTERPLAN quick win 14), new or replanned.
    const plan = (Array.isArray(st.plan) ? st.plan : []).filter(
      (s): s is string => typeof s === "string" && s.trim() !== "",
    );
    if (plan.length && JSON.stringify(plan) !== planSent) {
      planSent = JSON.stringify(plan);
      deps.onAgentEvent?.({ event: "agent_plan", data: { id, plan } });
    }
    if (!st.done || !st.result) continue;

    for (const b of st.benched ?? []) benchFromNative(b);
    const r = st.result;
    const result: ToolResult = {
      ok: r.ok,
      summary: r.summary,
      ...(r.error ? { error: r.error } : {}),
      ...(r.needsApproval ? { needsApproval: true } : {}),
      proof: { app: r.app, route: r.route, cause: r.cause, code: r.code },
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
