/* asking.js — how a question on a sheet (Prompts.jsx) is worded. */

export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** Longer than this a title is a paragraph: the question is asked short, the rest under it. */
export const LONG = 72;

/** "send report.pdf to your PC" as a question, with what doesn't fit in one set under it. */
export function mayI(reason) {
  const said = (reason || "do this").trim().replace(/\.$/, "");
  const cut = said.indexOf(": ");
  if (cut > 0 && cut < LONG)
    return { ask: `May I ${said.slice(0, cut)}?`, what: said.slice(cut + 2) };
  return said.length > LONG
    ? { ask: "May I do this?", what: cap(said) }
    : { ask: `May I ${said}?`, what: "" };
}

/** "Papa (+1 555 0100) on WhatsApp": who, and the number in the middle of it. */
export function whoIs(target) {
  const [, before, number, after] = /^(.*?) \(([^)]*)\)(.*)$/.exec(target) ?? [];
  return number ? { who: before + after, number } : { who: target, number: "" };
}
