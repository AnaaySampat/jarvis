/* steps.js — a recorded step's line (core memory/demonstration.rs) as the pages draw it: the
   buttons it names apart from the words, what is asked each time under it, and which step a
   run stopped at. The lines are the app's own, never the user's or another app's sentence. */

/** `parts`: words and, as {key}, the names of buttons in the other app. */
export function readStep(line) {
  const typed = /^(Type into .+): your (.+)$/.exec(line);
  const row = /^(Tap|Long-press) the “.*” row that says your (.+)$/.exec(line);
  if (row) return { parts: [`${row[1]} the row with your ${row[2]}`], sub: "" };
  const parts = (typed ? typed[1] : line)
    .split(/(“[^”]+”)/)
    .filter(Boolean)
    .map((p) => (/^“.+”$/.test(p) ? { key: p.slice(1, -1) } : p));
  return { parts, sub: typed ? `Your ${typed[2]}, which I ask for each time` : "" };
}

/** The step (from 0) a run's reason names: "Step 2 (Tap “Search”) didn't…", or, when the app's
 *  screens changed, the step's own line first. -1 when it names none. */
export function stoppedAt(lines, reason = "") {
  const numbered = /^Step (\d+)\b/.exec(reason);
  if (numbered) {
    const i = Number(numbered[1]) - 1;
    return i < lines.length ? i : -1;
  }
  return lines.findIndex(
    (l) => l.length > 3 && reason.startsWith(`${l.replace(/: your .+$/, "")}:`),
  );
}

/** A run's reason as a sentence. One that starts with the step's own line ("Tap “Search”: it
 *  isn't there") names the step by its number instead: the line is drawn right under it. */
export function whyOff(lines, reason) {
  const at = stoppedAt(lines, reason);
  const why = !/^Step \d/.test(reason) && at >= 0 ? reason.split(/”?: /).slice(1).join(": ") : "";
  const said = why ? `I stopped at step ${at + 1}: ${why}` : reason;
  return said && !/[.!?]$/.test(said) ? `${said}.` : said;
}

/** The problems of a recording that can't be learned, each at the step it names (the review
 *  numbers its lines from 1, "Open Clock"), and the ones about the whole of it. */
export function placeProblems(problems) {
  const at = new Map();
  const whole = [];
  for (const p of problems) {
    const m = /^Step (\d+)(?:\s*\([^)]*\))?:?\s+(.+)$/s.exec(p);
    if (!m) whole.push(p);
    else {
      const words = m[2].charAt(0).toUpperCase() + m[2].slice(1);
      const i = Number(m[1]) - 1;
      at.set(i, at.has(i) ? `${at.get(i)} ${words}` : words);
    }
  }
  return { at, whole };
}
