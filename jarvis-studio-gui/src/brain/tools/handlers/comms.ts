/**
 * Handlers for `message` and `call`: one native step with an up-front approval of
 * exactly that person, number and text.
 */

import {
  contactQuestion,
  forgetContactChoice,
  noteContactQuestion,
  noteContactSent,
  rememberedContact,
} from "../../memory/contactChoices";
import { documentHtml, fileName, getArtifact, listArtifacts, type Artifact } from "../../artifacts";
import { receivedFile } from "../../chatFiles";
import type { ActionSpec, ToolResult } from "../../types";
import type { DecisionRouter, DecisionView, DirectControl } from "../../platform";
import type { DispatchDeps, Handler } from "./shared";
import { UNANSWERED, approved } from "../../operator/controller";
import { ATTACH_ON_WHATSAPP_ONLY, PHOTOS_ON_WHATSAPP_ONLY } from "../attach";

export const comm: Handler = (spec, deps) => runComm(deps, spec);

/**
 * A message or a call, in one step instead of a phone_task. Native looks the person
 * up first; the user approves exactly that person, number and text (a send can't be
 * taken back, and a web page or message the model read could have asked for it —
 * SECURITY M1); only then does native send to the approved number.
 *
 * A name that matches several contacts is a question for the user ("Which Priya?", a card
 * with a button per person and the same choice on a notification: `askWhichOne`); once answered and
 * sent, the answer is offered first for that name next time (memory/contactChoices.ts),
 * still through the same approval, and declining it forgets the choice.
 *
 * A message can carry a file JARVIS made (`file`) or photos and videos the user picks in
 * Android's photo picker (`pickPhotos`), on WhatsApp only. The picker opens once the person
 * is known, and the card names what was picked; WhatsApp opens with it attached and the user
 * taps Send there, so the result says attached, never sent.
 */
async function runComm(deps: DispatchDeps, spec: ActionSpec): Promise<ToolResult> {
  const calling = spec.type === "call";
  const to = String(spec.to ?? "").trim();
  const fileRef = calling ? "" : String(spec.file ?? "").trim();
  const picking = !calling && !fileRef && spec.pickPhotos === true;
  // Words never go with a file: WhatsApp sends a document without them, so a card showing
  // them beside the file promised words that never arrived (device run 2026-12-17).
  const said = String(spec.text ?? "").trim();
  const text = fileRef || picking ? "" : said;
  if (!to)
    return {
      ok: false,
      summary: calling ? "Who should I call, sir?" : "Who should I message, sir?",
    };
  if (!calling && !text && !fileRef && !picking)
    return { ok: false, summary: "What should the message say, sir?" };

  const direct = deps.platform.direct;
  const app = calling
    ? spec.app === "whatsapp"
      ? "whatsapp"
      : "phone"
    : String(spec.app ?? "whatsapp");
  // A file JARVIS made, found before anyone is looked up: a wrong one stops here.
  const outgoing = fileRef ? await attachment(fileRef, app) : null;
  if (outgoing && !outgoing.ok) return outgoing.refusal;
  if (picking && app !== "whatsapp")
    return { ok: false, summary: PHOTOS_ON_WHATSAPP_ONLY, error: "unsupported" };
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
      const asked = await askWhichOne(deps, to, found.names, {
        calling,
        app,
        text,
        video: calling && app === "whatsapp" && spec.video === true,
        file: Boolean(fileRef),
        photos: picking,
      });
      if (asked.kind === "stop") return asked.result;
      if (asked.kind === "picked") {
        // Exactly the person picked, by their full saved name: one match, or nothing goes.
        const chosen = await direct.resolveContact(asked.name, app);
        if (!chosen.ok)
          return {
            ok: false,
            summary: `I couldn't find ${asked.name} again, sir, so nothing was ${calling ? "called" : "sent"}. ${chosen.summary}`,
            error: chosen.error,
          };
        found = chosen;
      }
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
  // The file is written out only now, for exactly the send the user is about to approve.
  let file: { path: string; label: string; name: string } | null = null;
  if (picking) {
    const picked = await pickPhotos(direct);
    if (!picked.ok) return picked.refusal;
    file = picked.file;
  } else if (outgoing?.ok && outgoing.path) {
    file = {
      path: outgoing.path,
      name: outgoing.name,
      label: `${outgoing.name} (${outgoing.what}, ${sizeLabel(outgoing.bytes ?? 0)})`,
    };
  } else if (outgoing?.ok) {
    if (!direct.saveAttachment)
      return {
        ok: false,
        summary: "I can only attach files on the phone, sir. Nothing was sent.",
        error: "capability_unavailable",
      };
    const saved = await direct.saveAttachment(outgoing.name, outgoing.content);
    if (!saved.ok)
      return {
        ok: false,
        summary: `I couldn't attach “${outgoing.title}”, so nothing was sent.`,
        data: { reason: saved.summary },
        error: "file_unavailable",
      };
    file = {
      path: saved.path,
      name: saved.name,
      label: `${saved.name} (${outgoing.what}, ${sizeLabel(saved.bytes)})`,
    };
  }
  const reason = calling
    ? `${video ? "video call" : "call"} ${who}${where}${asBefore}`
    : file
      ? `attach ${file.label} for ${who}${where}${asBefore}`
      : `send “${text.slice(0, 200)}” to ${who}${where}${asBefore}`;
  // The native decision (Decisions.kt, F4): the same yes is asked on a Send / Cancel
  // notification, which also stays answerable after the card gives up (parked, 2 h).
  // Native runs exactly this once approved; without a native side the card alone asks.
  const router = direct.decisions;
  const payload = calling
    ? { action: "call", to, ...target, text: "", video }
    : {
        action: "message",
        to,
        ...target,
        text,
        video: false,
        ...(file ? { file: file.path, fileName: file.name } : {}),
      };
  const decisionId = router
    ? await router.open(
        calling ? "call" : "message",
        calling
          ? `${video ? "Video call" : "Call"} ${who}${where}?`
          : file
            ? `Send ${file.name} to ${who}${where}?`
            : `Send to ${who}${where}?`,
        calling
          ? video
            ? "Video call"
            : "Voice call"
          : file
            ? `${picking ? "" : "File: "}${file.label}. You tap Send in WhatsApp.`
            : text,
        payload,
      )
    : null;
  const decision = await deps.authorizePhoneAction({
    taskId: `${spec.type}_${Date.now()}`,
    risk: "R2",
    action: calling ? "call" : "message",
    target: `${who}${where}`,
    contact: target.name,
    app: target.app,
    reason,
    ...(calling || !text ? {} : { text }),
    ...(file ? { file: file.label } : {}),
    ...(usual ? { usual: to } : {}),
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
        summary: file
          ? "Nothing sent yet. Unlock and tap Send on the notification within 2 hours to attach it. Then check the chat and tap Send in WhatsApp."
          : `I haven't ${calling ? "called anyone" : "sent that"} yet, sir — it's waiting on a notification. ` +
            `Tap ${calling ? "Call" : "Send"} there in the next 2 hours, with the phone unlocked, or Cancel.`,
        error: "approval_parked",
        // The chat row settles when this decision does (toolActivity.ts, decisions.ts).
        data: { decisionId },
      };
    return {
      ok: false,
      summary: `I didn't ${verb} that, sir — ${UNANSWERED}`,
      error: "approval_unanswered",
    };
  }
  // An attached file waits on the user's own tap on WhatsApp's Send: the result says it is
  // attached, never sent, so no reply can turn it into "Sent to Dad" (rule 3).
  const marked = (result: ToolResult): ToolResult => {
    if (result.ok && !file) noteContactSent(target.name);
    return file && result.ok
      ? {
          ...result,
          data: {
            ...((result.data as Record<string, unknown> | undefined) ?? {}),
            attached: file.name,
            sent: false,
          },
          ...(said ? { note: WORDS_LEFT_OUT } : {}),
        }
      : result;
  };
  if (!decisionId || !router) {
    if (!approved(decision)) return denied();
    const result = calling
      ? await direct.call(target, video)
      : file
        ? await direct.message(target, text, file.path)
        : await direct.message(target, text);
    return marked(result);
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
      return marked(result);
    }
    view = res.decision ?? null;
  }
  view = await settledDecision(router, decisionId, view);
  return marked(decisionResult(view, verb, denied));
}

/** The job a "which one?" is for, so its card and notification say what the pick leads to. */
interface PendingComm {
  calling: boolean;
  app: string;
  text: string;
  video: boolean;
  file: boolean;
  /** Photos the user will pick once the person is known. */
  photos: boolean;
}

type WhichOne =
  | { kind: "picked"; name: string }
  /** Cancelled, parked on the notification, or gone: the turn ends with this. */
  | { kind: "stop"; result: ToolResult }
  /** No way to ask here (no card, nothing to choose): the lookup's "ambiguous" goes back
   *  to the model, which asks in chat. */
  | { kind: "none" };

/**
 * "Which Priya?" (MASTERPLAN F4, a question decision): asked on a card with one button per
 * person and, with a native side, on a notification with the same buttons; first answer
 * wins. Picking only names someone; the send or call still has its own approval. Unanswered,
 * the question is parked on its notification (2 h): a pick there carries the job on
 * natively, to the same Send / Cancel for that person (Decisions.kt).
 */
async function askWhichOne(
  deps: DispatchDeps,
  to: string,
  names: string[],
  job: PendingComm,
): Promise<WhichOne> {
  const q = contactQuestion(to, names);
  if (!q || !deps.askPhoneChoice) return { kind: "none" };
  const verb = job.calling ? "call" : "send";
  const detail = job.calling
    ? job.video
      ? "Video call"
      : "Voice call"
    : job.photos
      ? "To send photos you pick"
      : job.file
        ? "To send a file"
        : `Message: “${job.text.slice(0, 200)}”`;
  const router = deps.platform.direct.decisions;
  const payload = {
    action: "question",
    query: to,
    options: q.options,
    // Native carries a parked job on only where it can, exactly (DecisionCore.chainable);
    // a file is written out only for an approved send, and photos are picked only once the
    // person is known, so neither rides along.
    ...(job.file || job.photos
      ? {}
      : {
          then: {
            action: job.calling ? "call" : "message",
            app: job.app,
            text: job.calling ? "" : job.text,
            video: job.video,
          },
        }),
  };
  const decisionId = router
    ? await router
        .open("question", q.title, `${q.options.join(" or ")}\n${detail}`, payload)
        .catch(() => null)
    : null;
  const answer = await deps.askPhoneChoice({
    question: q.title,
    options: q.options,
    detail,
    ...(decisionId ? { decisionId } : {}),
  });
  const cancelled: WhichOne = {
    kind: "stop",
    result: {
      ok: false,
      summary: `Okay, sir, I won't ${job.calling ? "call" : "message"} anyone.`,
      error: "approval_denied",
    },
  };
  const unanswered: WhichOne = {
    kind: "stop",
    result: {
      ok: false,
      summary: `I didn't ${job.calling ? "call anyone" : "send anything"}. ${q.spoken}`,
      error: "approval_unanswered",
    },
  };
  // The native row is the truth once it exists: whoever answered first.
  const fromRow = (view: DecisionView | null | undefined): WhichOne => {
    if (view?.state === "answered" && view.choice) return { kind: "picked", name: view.choice };
    if (view?.state === "declined") return cancelled;
    return unanswered;
  };
  if (!decisionId || !router) {
    if (typeof answer === "object") {
      const name = q.options[answer.pick];
      return name ? { kind: "picked", name } : cancelled;
    }
    if (answer === "cancel") return cancelled;
    // No notification to wait on: the model asks in chat instead.
    return { kind: "none" };
  }
  if (answer === "elsewhere") return fromRow(await router.status(decisionId));
  const reply = await router.answer(
    decisionId,
    typeof answer === "object" ? `pick:${answer.pick}` : answer === "cancel" ? "cancel" : "park",
  );
  if (answer === "unanswered" && reply.ok) {
    const later = payload.then
      ? `${q.pick} in the next 2 hours. I'll ask you to approve the ${verb === "call" ? "call" : "message"}.`
      : `${q.pick} in the next 2 hours, then ask me again.`;
    return {
      kind: "stop",
      result: {
        ok: false,
        summary: `I haven't ${job.calling ? "called anyone" : "sent anything"} yet. ${q.spoken} ${later}`,
        error: "question_parked",
      },
    };
  }
  // The native row didn't answer at all (the bridge failed): the card's own pick stands.
  if (!reply.decision && typeof answer === "object" && q.options[answer.pick])
    return { kind: "picked", name: q.options[answer.pick] };
  return fromRow(reply.decision);
}

/** How many picked names the card lists before "and N more". */
const NAMES_SHOWN = 5;

/**
 * Photos and videos the user picks for this send, in Android's photo picker (pick_media):
 * native copies them into one outbox folder, which the message attaches whole. Closing the
 * picker or picking nothing sends nothing.
 */
async function pickPhotos(
  direct: DirectControl,
): Promise<
  | { ok: true; file: { path: string; label: string; name: string } }
  | { ok: false; refusal: ToolResult }
> {
  if (!direct.pickMedia)
    return {
      ok: false,
      refusal: {
        ok: false,
        summary: "I can only attach photos on the phone, sir. Nothing was sent.",
        error: "capability_unavailable",
      },
    };
  const picked = await direct.pickMedia();
  if (!picked.ok)
    return {
      ok: false,
      refusal:
        picked.error === "nothing_picked"
          ? {
              ok: false,
              summary: "No photos were picked, sir, so nothing was attached or sent.",
              // The user's own no, like a Cancel on the card.
              error: "approval_denied",
            }
          : // Native's own words, which say nothing was attached (PhonePlugin.pickMedia).
            { ok: false, summary: picked.summary, error: picked.error },
    };
  const shown = picked.names.slice(0, NAMES_SHOWN).join(", ");
  const more = picked.names.length - NAMES_SHOWN;
  const names = more > 0 ? `${shown} and ${more} more` : shown;
  return {
    ok: true,
    file: {
      path: picked.path,
      name: picked.label,
      label: `${picked.label} (${sizeLabel(picked.bytes)})${names ? `: ${names}` : ""}`,
    },
  };
}

/** For the model, when it gave words with a file: they were left out, and why. */
const WORDS_LEFT_OUT =
  "The words given with the file were left out: WhatsApp sends a file without them. If " +
  "they matter, send them in a message of their own.";

/** A file to attach, or the refusal that stops the send before anyone is looked up. */
type Outgoing =
  | {
      ok: true;
      title: string;
      name: string;
      content: string;
      what: string;
      /** A file already on the phone (one that came from the PC, chatFiles.ts): native's
       *  Outbox copy, attached as it is. */
      path?: string;
      bytes?: number;
    }
  | { ok: false; refusal: ToolResult };

async function attachment(ref: string, app: string): Promise<Outgoing> {
  if (app !== "whatsapp")
    return {
      ok: false,
      refusal: { ok: false, summary: ATTACH_ON_WHATSAPP_ONLY, error: "unsupported" },
    };
  const made = await findArtifact(ref);
  // A file that came from the paired PC (devices-v1), saved on the phone this session.
  const fromPc = made ? undefined : receivedFile(ref);
  if (fromPc?.outboxPath)
    return {
      ok: true,
      title: fromPc.name,
      name: fromPc.name,
      content: "",
      what: "file from your PC",
      path: fromPc.outboxPath,
      bytes: fromPc.bytes,
    };
  if (!made)
    return {
      ok: false,
      refusal: {
        ok: false,
        summary:
          `I can't find “${ref}” among the pages, documents and code I've made, so nothing ` +
          "was sent. I can attach something I made, or photos and videos you pick; other " +
          "files on the phone can't be attached.",
        error: "file_not_found",
        note: "For photos or videos on the phone, call send_message with pick_photos true instead of `file`.",
      },
    };
  return { ok: true, title: made.title, ...attachmentOf(made) };
}

/** The artifact `ref` names: its id from make_artifact's receipt, or else its exact title. */
async function findArtifact(ref: string): Promise<Artifact | undefined> {
  const byId = await getArtifact(ref).catch(() => undefined);
  if (byId) return byId;
  const want = ref.toLowerCase();
  const all = await listArtifacts().catch(() => [] as Artifact[]);
  return all.find((a) => a.title.trim().toLowerCase() === want);
}

/**
 * What the other person gets: a document as a readable web page (any phone opens one, few
 * open Markdown), a page as it is, code as its source file.
 */
export function attachmentOf(a: Artifact): { name: string; content: string; what: string } {
  if (a.kind === "doc")
    return {
      name: fileName({ title: a.title, kind: "page" }),
      content: documentHtml(a.title, a.content),
      what: "document",
    };
  return { name: fileName(a), content: a.content, what: a.kind === "page" ? "web page" : "code" };
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${Math.max(bytes, 1)} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
    !!v && ["done", "failed", "unverified", "declined", "expired"].includes(v.state);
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
  return {
    ok: view.ok,
    summary: view.summary || (view.ok ? "Done." : `The ${verb} didn't go through.`),
    // "unverified": it may have gone out, so the turn mustn't do it again.
    ...(view.ok
      ? {}
      : { error: view.state === "unverified" ? "native_outcome_unknown" : "native_action_failed" }),
  };
}

const COMM_APP_LABEL: Record<string, string> = { whatsapp: "WhatsApp", sms: "SMS" };
