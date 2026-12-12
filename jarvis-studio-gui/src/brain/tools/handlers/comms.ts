/**
 * Handlers for `message` and `call`: one native step with an up-front approval of
 * exactly that person, number and text.
 */

import type { ActionSpec, ToolResult } from "../../types";
import type { DispatchDeps, Handler } from "./shared";

export const comm: Handler = (spec, deps) => runComm(deps, spec);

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

  // No number: found only through WhatsApp's own search (saved only in WhatsApp), so the
  // card says so — the name is all native will match, exactly, before it sends.
  const who =
    target.number && target.number !== target.name
      ? `${target.name} (${target.number})`
      : target.route === "search"
        ? `${target.name} (as saved in WhatsApp, no number)`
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
