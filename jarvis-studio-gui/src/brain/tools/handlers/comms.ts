/**
 * Handlers for `message` and `call`: one native step with an up-front approval of
 * exactly that person, number and text.
 */

import {
  forgetContactChoice,
  noteContactQuestion,
  noteContactSent,
  rememberedContact,
} from "../../memory/contactChoices";
import type { ActionSpec, ToolResult } from "../../types";
import type { DispatchDeps, Handler } from "./shared";
import { UNANSWERED, approved } from "../../operator/controller";

export const comm: Handler = (spec, deps) => runComm(deps, spec);

/**
 * A message or a call, in one step instead of a phone_task. Native looks the person
 * up first; the user approves exactly that person, number and text (a send can't be
 * taken back, and a web page or message the model read could have asked for it —
 * SECURITY M1); only then does native send to the approved number.
 *
 * A name that matches several contacts is a question for the user; once answered and
 * sent, the answer is offered first for that name next time (memory/contactChoices.ts),
 * still through the same approval, and declining it forgets the choice.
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
  let found = await direct.resolveContact(to, app);
  // "Which Priya?" answered before: offer that one, by its full name, to the same approval.
  let usual: string | null = null;
  if (!found.ok && found.error === "ambiguous" && found.names?.length) {
    usual = rememberedContact(to, found.names);
    const again = usual ? await direct.resolveContact(usual, app) : null;
    if (again?.ok) found = again;
    else {
      usual = null;
      noteContactQuestion(to, found.names);
    }
  }
  if (!found.ok) return { ok: false, summary: found.summary, error: found.error };
  const target = found.target;
  const asBefore = usual ? `, as before for “${to}”` : "";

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
      ? `${video ? "video call" : "call"} ${who}${where}${asBefore}`
      : `send “${text.slice(0, 200)}” to ${who}${where}${asBefore}`,
    ...(calling ? {} : { text }),
    untrustedScreenText: "",
  });
  if (decision === "unanswered") {
    // Not a no: the choice of contact stands.
    return {
      ok: false,
      summary: `I didn't ${calling ? "call" : "send"} that, sir — ${UNANSWERED}`,
      error: "approval_unanswered",
    };
  }
  if (!approved(decision)) {
    // Maybe it was the other one: don't offer this one for the name again.
    if (usual) forgetContactChoice(to);
    const unlearned = usual ? ` I won't assume “${to}” means ${target.name} next time.` : "";
    return {
      ok: false,
      summary: `I didn't ${calling ? "call" : "send"} that, sir — you didn't approve it.${unlearned}`,
      error: "approval_denied",
    };
  }
  const result = calling ? await direct.call(target, video) : await direct.message(target, text);
  if (result.ok) noteContactSent(target.name);
  return result;
}

const COMM_APP_LABEL: Record<string, string> = { whatsapp: "WhatsApp", sms: "SMS" };
