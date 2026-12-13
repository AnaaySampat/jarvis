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
import type { DecisionRouter, DecisionView } from "../../platform";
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
  const reason = calling
    ? `${video ? "video call" : "call"} ${who}${where}${asBefore}`
    : `send “${text.slice(0, 200)}” to ${who}${where}${asBefore}`;
  // The native decision (Decisions.kt, F4): the same yes is asked on a Send / Cancel
  // notification, which also stays answerable after the card gives up (parked, 2 h).
  // Native runs exactly this once approved; without a native side the card alone asks.
  const router = direct.decisions;
  const payload = calling
    ? { action: "call", to, ...target, text: "", video }
    : { action: "message", to, ...target, text, video: false };
  const decisionId = router
    ? await router.open(
        calling ? "call" : "message",
        calling ? `${video ? "Video call" : "Call"} ${who}${where}?` : `Send to ${who}${where}?`,
        calling ? (video ? "Video call" : "Voice call") : text,
        payload,
      )
    : null;
  const decision = await deps.authorizePhoneAction({
    taskId: `${spec.type}_${Date.now()}`,
    risk: "R2",
    action: calling ? "call" : "message",
    target: `${who}${where}`,
    reason,
    ...(calling ? {} : { text }),
    untrustedScreenText: "",
    ...(decisionId ? { decisionId } : {}),
  });
  const verb = calling ? "call" : "send";
  const denied = (): ToolResult => {
    // Maybe it was the other one: don't offer this one for the name again.
    if (usual) forgetContactChoice(to);
    const unlearned = usual ? ` I won't assume “${to}” means ${target.name} next time.` : "";
    return {
      ok: false,
      summary: `I didn't ${verb} that, sir — you didn't approve it.${unlearned}`,
      error: "approval_denied",
    };
  };
  if (decision === "unanswered") {
    // Not a no: the choice of contact stands.
    if (decisionId)
      return {
        ok: false,
        summary:
          `I haven't ${calling ? "called" : "sent"} that yet, sir — it's waiting on a notification. ` +
          `Tap ${calling ? "Call" : "Send"} there in the next 2 hours, with the phone unlocked, or Cancel.`,
        error: "approval_parked",
      };
    return {
      ok: false,
      summary: `I didn't ${verb} that, sir — ${UNANSWERED}`,
      error: "approval_unanswered",
    };
  }
  if (!decisionId || !router) {
    if (!approved(decision)) return denied();
    const result = calling ? await direct.call(target, video) : await direct.message(target, text);
    if (result.ok) noteContactSent(target.name);
    return result;
  }
  // The card's answer goes to the native row; if the notification was answered first,
  // the row's own outcome is what happened.
  let view: DecisionView | null = null;
  if (decision !== "elsewhere") {
    const res = await router.answer(decisionId, approved(decision) ? "send" : "cancel");
    if (!String(res.error ?? "").startsWith("already_")) {
      if (!approved(decision)) return denied();
      const result: ToolResult = { ...res };
      delete (result as { decision?: unknown }).decision;
      if (result.ok) noteContactSent(target.name);
      return result;
    }
    view = res.decision ?? null;
  }
  view = await settledDecision(router, decisionId, view);
  return decisionResult(view, verb, denied, target.name);
}

/** The decision once it has stopped moving: the notification's send can still be running
 *  when the card hears it was answered. Polls the row, never the event bridge (§5). */
async function settledDecision(
  router: DecisionRouter,
  id: string,
  seen: DecisionView | null,
  timeoutMs = 60_000,
): Promise<DecisionView | null> {
  const done = (v: DecisionView | null) =>
    !!v && ["done", "failed", "declined", "expired"].includes(v.state);
  let view = seen;
  const until = Date.now() + timeoutMs;
  while (!done(view) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 500));
    view = await router.status(id);
  }
  return view;
}

/** What a decision answered on the notification comes to, on its own row's word. */
function decisionResult(
  view: DecisionView | null,
  verb: string,
  denied: () => ToolResult,
  name: string,
): ToolResult {
  if (!view || view.state === "approved")
    return {
      ok: false,
      summary: `It was approved on the notification, but the phone hasn't confirmed the ${verb === "call" ? "call" : "message"} yet, sir. Check before trying again.`,
      error: "native_outcome_unknown",
    };
  if (view.state === "declined") return denied();
  if (view.state === "expired" || view.state === "open")
    return {
      ok: false,
      summary: `I didn't ${verb} that, sir — ${UNANSWERED}`,
      error: "approval_unanswered",
    };
  if (view.ok) noteContactSent(name);
  return {
    ok: view.ok,
    summary: view.summary || (view.ok ? "Done." : `The ${verb} didn't go through.`),
    ...(view.ok ? {} : { error: "native_action_failed" }),
  };
}

const COMM_APP_LABEL: Record<string, string> = { whatsapp: "WhatsApp", sms: "SMS" };
