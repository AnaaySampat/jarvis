/* wording.js — small sums and sentences for the settings pages. */
import { dayWords } from "../dates";

/** Words typed with straight quotes (the articles, the core's sentences) as the pages set them. */
export const curly = (s = "") =>
  s
    .replace(/'/g, "’")
    .replace(/(^|[\s([*])"/gm, "$1“")
    .replace(/"/g, "”");

/** "9 passed, 1 skipped": only the counts that aren't zero. */
export function counts(t) {
  const parts = ["passed", "failed", "skipped"].filter((k) => t[k] > 0).map((k) => `${t[k]} ${k}`);
  return parts.length ? parts.join(", ") : "Nothing ran";
}

/** "Last night" for the night that ended this morning ("2026-12-16"), else its date. */
export function nightWords(night, now) {
  const [y, m, d] = String(night ?? "")
    .split("-")
    .map(Number);
  if (!y || !m || !d) return "The last night";
  const day = dayWords(new Date(y, m - 1, d, 12).getTime(), now);
  return day === "Today"
    ? "Last night"
    : day === "Yesterday"
      ? "The night before last"
      : `The night of ${day}`;
}

/** "None", "Notes", "2, 1 on": the line about them in Advanced. */
export function serversLine({ servers }) {
  if (!servers.length) return "None";
  const on = servers.filter((s) => s.enabled).length;
  return `${servers.length === 1 ? servers[0].label : servers.length}, ${on === servers.length ? "on" : on ? `${on} on` : "off"}`;
}

const tag = (v) => String(v.language || "").replace(/_/g, "-");
const root = (code) => code.toLowerCase().split("-")[0];

/** "British English" for "en-GB"; the code itself where the phone knows no name for it. */
function named(code) {
  try {
    const name = new Intl.DisplayNames([navigator.language || "en"], { type: "language" }).of(code);
    return name ? name[0].toUpperCase() + name.slice(1) : code;
  } catch {
    return code;
  }
}

/** The voices by language, the phone's own first: `[{code, name, voices: [{value, title, sub}]}]`.
 *  Android's names for them ("en-gb-x-rjs-local") say nothing, so they are numbered. */
export function voiceGroups(voices, mine) {
  const groups = new Map();
  for (const v of voices) {
    const code = tag(v);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(v);
  }
  const near = (code) => (root(code) === root(mine) ? (code === mine ? 0 : 1) : 2);
  return [...groups]
    .map(([code, all]) => ({
      code,
      name: named(code),
      near: near(code) < 2,
      voices: all.map((v, i) => ({
        value: v.name,
        title: `Voice ${i + 1}`,
        sub: v.network ? `${v.name}. Needs the internet.` : v.name,
      })),
    }))
    .sort((a, b) => near(a.code) - near(b.code) || a.name.localeCompare(b.name));
}
