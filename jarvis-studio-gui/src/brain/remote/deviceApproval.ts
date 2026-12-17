/**
 * The one yes every cross-device act waits for (devices-v1, MASTERPLAN idea 12): a link or
 * file handed to the PC, a file fetched from it, a cast to a TV, an MCP tool that may change
 * something, each step of a cross-device plan that acts. The same yes is asked on the in-app
 * card and on the F4 Send / Cancel notification (Decisions.kt kind "device", "Allow" /
 * "Cancel", lock screen: "JARVIS needs your OK to act on another device"); first answer wins.
 *
 * Nothing runs natively for a device decision: native only records the yes, and the turn
 * waiting here carries the act out. So a device decision is never parked: it lives 5
 * minutes (DecisionCore.DEVICE_MS), and one this turn stopped waiting on is cancelled.
 *
 * Doubt is a no: a missing router and card, a decision that can't be opened, or a status
 * that can't be read never counts as approved.
 */

import type { ToolResult } from "../types";
import type { DispatchDeps } from "../tools/handlers/shared";
import { approved, UNANSWERED } from "../operator/controller";
import type { DecisionRouter, DecisionView } from "../platform";

export type DeviceTarget = "pc" | "tv" | "phone" | "mcp";

export interface DeviceAct {
  target: DeviceTarget;
  /** What it does, short and stable ("handoff_url", "send_file", "cast", "mcp_call"…). */
  act: string;
  /** The question, naming the device: "Open this on your PC?". */
  title: string;
  /** What exactly: the link, the file and its size, the tool and its arguments. */
  body: string;
  /** The card's "why" line, said as what will happen. */
  reason: string;
  /** Who it is for on the card ("your PC", "Living room TV"). */
  targetLabel: string;
}

/** How often a turn without a card polls the notification's row. */
export const DEVICE_POLL_MS = 1_000;
/** How long a turn without a card waits on the notification (DecisionCore.DEVICE_MS). */
export const DEVICE_WAIT_MS = 5 * 60_000;

export type DeviceApproval = { ok: true } | { ok: false; result: ToolResult };

function refused(summary: string, error: string): DeviceApproval {
  return { ok: false, result: { ok: false, summary, error } };
}

const DENIED = (label: string) =>
  refused(`I didn't do that on ${label}, sir — you didn't approve it.`, "approval_denied");

/** Read the row's answer: approved (done), declined, or nothing yet. */
function verdict(view: DecisionView | null): "yes" | "no" | "open" {
  if (!view) return "open";
  if (view.state === "done" && view.ok) return "yes";
  if (view.state === "open" || view.state === "approved") return "open";
  return "no";
}

/**
 * Ask for the yes. With the app's card (a foreground turn) the card and the notification
 * race; without it (a turn the user isn't looking at) only the notification asks, and this
 * waits on it up to [DEVICE_WAIT_MS]. With neither, nothing is acted on.
 */
export async function approveDeviceAct(
  deps: Pick<DispatchDeps, "authorizePhoneAction" | "platform">,
  act: DeviceAct,
  opts: {
    pollMs?: number;
    waitMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<DeviceApproval> {
  const router: DecisionRouter | undefined = deps.platform?.direct?.decisions;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let decisionId: string | null = null;
  if (router) {
    try {
      decisionId = await router.open("device", act.title, act.body, {
        action: "device",
        target: act.target,
        act: act.act,
      });
    } catch {
      decisionId = null;
    }
  }
  const cancel = async () => {
    if (decisionId && router) await router.answer(decisionId, "cancel").catch(() => undefined);
  };
  if (deps.authorizePhoneAction) {
    const decision = await deps.authorizePhoneAction({
      taskId: `device_${act.act}_${now()}`,
      risk: "R2",
      action: `device:${act.act}`,
      target: act.targetLabel,
      reason: act.reason,
      text: act.body,
      untrustedScreenText: "",
      ...(decisionId ? { decisionId } : {}),
    });
    if (decision === "elsewhere" && decisionId && router) {
      const view = await router.status(decisionId).catch(() => null);
      return verdict(view) === "yes" ? { ok: true } : DENIED(act.targetLabel);
    }
    if (decision === "unanswered") {
      await cancel();
      return refused(
        `I didn't do that on ${act.targetLabel}, sir — ${UNANSWERED}`,
        "approval_unanswered",
      );
    }
    if (!decisionId || !router) return approved(decision) ? { ok: true } : DENIED(act.targetLabel);
    // The card's answer goes to the row; a notification answered first decides instead.
    const res = await router
      .answer(decisionId, approved(decision) ? "send" : "cancel")
      .catch(() => null);
    if (res && String(res.error ?? "").startsWith("already_")) {
      return verdict(res.decision ?? null) === "yes" ? { ok: true } : DENIED(act.targetLabel);
    }
    if (!res || !res.ok)
      return refused("I couldn't record your answer, so I didn't do it.", "approval_failed");
    return approved(decision) ? { ok: true } : DENIED(act.targetLabel);
  }
  if (!decisionId || !router)
    return refused(
      `That needs your OK on the phone first, and I can't ask for it here, so I didn't do it.`,
      "approval_unavailable",
    );
  const until = now() + (opts.waitMs ?? DEVICE_WAIT_MS);
  while (now() < until) {
    const view = await router.status(decisionId).catch(() => null);
    const v = verdict(view);
    if (v === "yes") return { ok: true };
    if (v === "no") return DENIED(act.targetLabel);
    await sleep(opts.pollMs ?? DEVICE_POLL_MS);
  }
  await cancel();
  return refused(
    `I didn't do that on ${act.targetLabel}, sir — ${UNANSWERED}`,
    "approval_unanswered",
  );
}
