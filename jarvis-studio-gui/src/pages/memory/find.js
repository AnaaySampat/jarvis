/* find.js — looking through Memory (useMemorySync's snapshot): what each thing says, and the
   snapshot narrowed to the ones a search fits. Saved chats and automations have their own
   pages, so they aren't counted. */

const WORDS = {
  facts: (f) => [f.text],
  phrasings: (p) => [p.said, p.does],
  choices: (c) => [c.said, c.name],
  lessons: (l) => [l.where, l.line],
  approvals: (a) => [a.label],
};
const KINDS = Object.keys(WORDS);

const flat = (s) => String(s).toLowerCase().replace(/[’‘]/g, "'");

export const total = (memory) => KINDS.reduce((n, k) => n + (memory?.[k]?.length ?? 0), 0);

export function matching(memory, query) {
  if (!memory) return memory;
  const q = flat(query.trim());
  const fits = (kind) => (x) => WORDS[kind](x).some((w) => w && flat(w).includes(q));
  return {
    ...memory,
    ...Object.fromEntries(KINDS.map((k) => [k, (memory[k] ?? []).filter(fits(k))])),
  };
}
