/**
 * Decisions answered while JARVIS wasn't looking (Decisions.kt, MASTERPLAN F4): a
 * parked send approved later on its notification ran natively, and native already
 * posted its result. What's left for JS is what it would have done after the send:
 * remember which contact a name meant, only when the send went through, and record the
 * answer in the approval ledger (memory/approvals.ts). An expired one was never answered.
 */

import { noteApproval } from "./memory/approvals";
import { noteContactSent } from "./memory/contactChoices";
import { decisionTake, type DecisionView } from "./platform";

type SettledListener = (done: DecisionView[]) => void;
const settledListeners = new Set<SettledListener>();

/** Told of the decisions each look hands over (the chat settles a parked send's row:
 *  hooks/useChatActivity.js). Returns the unsubscribe. */
export function onDecisionsSettled(listener: SettledListener): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

/** Take the decisions native finished since the last look (handed over once). */
export async function collectDecisions(
  take: () => Promise<DecisionView[]> = decisionTake,
): Promise<DecisionView[]> {
  const done = await take();
  for (const d of done) {
    const name = String(d.payload?.name ?? "");
    if (d.state === "done" && d.ok && name && !d.payload?.file) noteContactSent(name);
    // Native hands over only decisions no turn reported: answered on the notification or in
    // the Waiting list (the card's own answers are recorded where it was tapped), so nothing
    // is counted twice.
    // A "which one?" question (kind `question`) is not an approval: its pick leads to a
    // Send / Cancel of its own.
    if ((d.kind === "message" || d.kind === "call") && d.state !== "expired")
      noteApproval({
        kind: d.kind,
        contact: name,
        app: String(d.payload?.app ?? ""),
        yes: d.state !== "declined",
        via: d.answeredBy || "notification",
      });
  }
  if (done.length)
    for (const listener of settledListeners) {
      try {
        listener(done);
      } catch {
        /* A display observer never changes what was recorded. */
      }
    }
  return done;
}
