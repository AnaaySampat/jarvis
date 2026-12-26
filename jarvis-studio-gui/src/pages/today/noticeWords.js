/* noticeWords.js — the words around what JARVIS notices (Notices.jsx, the home card). What a
   notice itself says comes from the core. */

export const KINDS = [
  {
    kind: "alarm",
    title: "An alarm that’s too late, or missing",
    sub: "In the evening, for the first thing tomorrow. I never change your alarms.",
  },
  {
    kind: "revise",
    title: "A shaky topic before a test",
    sub: "With a free hour for it",
  },
  { kind: "overlap", title: "Two things at once", sub: "Something of yours during a class" },
  { kind: "timetable", title: "No timetable for next week", sub: "When the last one ends" },
];

const titleOf = (kind) => KINDS.find((k) => k.kind === kind)?.title ?? kind;

/** What became of a kind's notifications, or "" before there were any. */
export function countLine(c) {
  if (!c?.shown) return "";
  const parts = [
    c.acted && `you used ${c.acted}`,
    c.no && `${c.no} not needed`,
    c.ignored && `${c.ignored} ignored`,
  ].filter(Boolean);
  const told = `Told you ${c.shown === 1 ? "once" : `${c.shown} times`} in 60 days`;
  const line = [told, ...parts].join(", ");
  return c.level === "card" ? `${line}. Only at home now.` : line;
}

export const quietLine = (kinds) =>
  `You didn’t need these, so I stopped: ${kinds.map(titleOf).join("; ")}. You can switch ${kinds.length === 1 ? "it" : "them"} on again here.`;

/** The page's row elsewhere: what is true now, or what it is for. */
export function noticeLine(status) {
  const n = status?.card.length ?? 0;
  if (n) return n === 1 ? status.card[0].title : `${n} things now`;
  if (status && KINDS.every((k) => status.off.includes(k.kind))) return "Off";
  return "Alarms, tests and clashes I tell you about";
}
