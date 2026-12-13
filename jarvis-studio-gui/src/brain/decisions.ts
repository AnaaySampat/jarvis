/**
 * Decisions answered while JARVIS wasn't looking (Decisions.kt, MASTERPLAN F4): a
 * parked send approved later on its notification ran natively, and native already
 * posted its result. What's left for JS is what it would have done after the send:
 * remember which contact a name meant, only when the send went through.
 */

import { noteContactSent } from "./memory/contactChoices";
import { decisionTake, type DecisionView } from "./platform";

/** Take the decisions native finished since the last look (handed over once). */
export async function collectDecisions(
  take: () => Promise<DecisionView[]> = decisionTake,
): Promise<DecisionView[]> {
  const done = await take();
  for (const d of done) {
    const name = String(d.payload?.name ?? "");
    if (d.state === "done" && d.ok && name) noteContactSent(name);
  }
  return done;
}
