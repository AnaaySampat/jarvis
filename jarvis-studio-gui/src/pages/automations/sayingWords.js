/* sayingWords.js — a recorded or learned automation in words: what the list says under it, what its
   page says to do next, and what its test runs did. */

import { skillName } from "../../brain/memory/atlasSkills";

/** Verified test runs before it may run by itself (core memory.atlas_readiness). */
export const RUNS = 3;

/** What it is called: the user's name for it, or the shape of the request it learned from a
 *  phone task ("send … to …"). */
export const nameOf = (p) => (p.template ? skillName(p.template) : p.name);

/** Something App Atlas learned, while App Atlas is off: it stays, and nothing uses it. */
export const resting = (p, atlasOn) =>
  Boolean(p.template) && !atlasOn && (p.status === "candidate" || p.status === "promoted");

const LEFT = { 1: "One more test run", 2: "Two more test runs", 3: "Three test runs to go" };

/** Under its name in the list. */
export function lineOf(p, atlasOn) {
  if (p.status === "disabled") return "Stopped working";
  if (resting(p, atlasOn)) return "Not in use while I don’t learn from tasks";
  if (p.status !== "candidate") return p.app ? `In ${p.app}` : "";
  if (p.atlas?.promotable) return "Ready to turn on";
  return LEFT[RUNS - p.verified] ?? "Being tested";
}

const asks = (p) => (p.brink ? ` I ask you before I press ${p.brink}.` : "");

/** How often a task really went as learned, since I learned it. */
const went = ({ matches, observed }) =>
  matches < observed
    ? `${matches} of the last ${observed} times`
    : observed === 1
      ? "The one time since"
      : `All ${observed} times since`;

/** What to do next, on its page. */
export function nextOf(p, atlasOn, reason) {
  if (p.status === "disabled") {
    if (reason) return `I’ve turned this off. ${reason}`;
    return p.template
      ? "I’ve turned this off, because the app’s screens changed. I learn it again the next time I do this task."
      : "I’ve turned this off after a run that didn’t go as you showed me.";
  }
  if (resting(p, atlasOn))
    return "I don’t use this now: learning to repeat tasks is off. Turn it on in Automations, under After a phone task.";
  if (p.status === "promoted")
    return p.template
      ? `Ask for something like this and I do it, checking each step.${asks(p)}`
      : `Ask for it and I do this, checking each step.${asks(p)}`;
  if (p.template) {
    const a = p.atlas;
    const record = a?.observed
      ? `${went(a)}, the task went the way I learned it.`
      : "I learned this from a task I did on your phone.";
    const next = a?.promotable
      ? "You can turn it on now."
      : `${LEFT[RUNS - p.verified] ?? "Another test run"} and I do it when you ask.`;
    return `${record} ${next}${asks(p)}`;
  }
  if (p.verified === 0) return "Test it three times and you can just ask for it.";
  return p.verified === 1
    ? "One test run passed. Two more and you can just ask for it."
    : "Two test runs passed. One more and you can just ask for it.";
}

/** Every run kept of a stored workflow, newest first: {at, ok, words}. */
export function runsOf(w) {
  if (!w) return [];
  return [
    ...w.successHistory.map((r) => ({
      at: r.verifiedAt,
      ok: true,
      words: "Every step worked",
    })),
    ...w.failureHistory.map((r) => ({
      at: r.failedAt,
      ok: false,
      words: r.kind === "cancelled" ? "You stopped it" : r.reason,
    })),
    ...w.driftHistory.map((r) => ({ at: r.detectedAt, ok: false, words: r.detail })),
  ].sort((a, b) => b.at - a.at);
}

/** Why it is off: what its last run said, when that is the run that turned it off. */
export function offReason(w) {
  const last = runsOf(w)[0];
  return w?.status === "disabled" && last && !last.ok ? last.words : "";
}
