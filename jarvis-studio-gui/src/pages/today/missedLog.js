/* missedLog.js — "What did I miss?" for the Today page: what the phone's event log (EventLog.kt)
   kept since the page was last looked at, put together by conversation, in words. Codes are
   hidden before anything is shown, as they are before a model reads them. */
import { eventLogQuery, redactCodes } from "../../brain/platform";
import { makeKV, readJson, writeJson } from "../../brain/memory/store";
import { clip } from "../../hud/homeFeed";
import { clockAt, dayWords } from "../dates";

const SEEN_KEY = "jarvis.android.missed-seen.v1";
const WEEK = 7 * 86_400_000; // the log keeps no longer
const LIMIT = 200;

/** From when: the last look, or the start of today before there was one. */
export function seenSince(now) {
  const seen = Number(readJson(makeKV(), SEEN_KEY, 0));
  return seen > 0 && seen <= now ? Math.max(seen, now - WEEK) : new Date(now).setHours(0, 0, 0, 0);
}
export const markSeen = (now) => writeJson(makeKV(), SEEN_KEY, now);

/** `{since, on, items}`; `on` false: nothing is being kept. Null when the log can't be read. */
export async function readMissed(now) {
  const since = seenSince(now);
  const res = await eventLogQuery(since, "", "", LIMIT).catch(() => null);
  if (!res || (!res.ok && !res.items && !res.on)) return null;
  const on = Boolean(res.enabled) || Object.values(res.on ?? {}).some(Boolean);
  return { since, on, items: res.items ?? [] };
}

const many = (n, one, more) => (n === 1 ? one : `${n} ${more}`);
const listed = (parts) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** "4 messages and a missed call", or "" for none. What JARVIS did itself isn't missed. */
export function counted(items) {
  const n = (test) => items.filter(test).length;
  const messages = n((e) => e.source === "notification" && e.kind === "message");
  const others = n((e) => e.source === "notification" && !["message", "sent"].includes(e.kind));
  const missed = n((e) => e.kind === "missed_call");
  const calls = n((e) => e.source === "call" && e.kind !== "missed_call");
  const events = n((e) => e.source === "calendar");
  return listed(
    [
      messages && many(messages, "a message", "messages"),
      missed && many(missed, "a missed call", "missed calls"),
      calls && many(calls, "a call", "calls"),
      others && many(others, "a notification", "notifications"),
      events && many(events, "a calendar event", "calendar events"),
    ].filter(Boolean),
  );
}

/** "14:00", or with its day when that isn't today. */
export function sinceWords(since, now) {
  const day = dayWords(since, now);
  const time = clockAt(since);
  if (day !== "Today") return `${day === "Yesterday" ? "yesterday" : day}, ${time}`;
  return time === "0:00" ? "midnight" : time;
}

/** The line under "What did I miss?" on Today. */
export function missedLine(log, now) {
  if (!log) return "";
  if (!log.on) return "I’m not keeping anything for this yet";
  return `${counted(log.items) || "Nothing"} since ${sinceWords(log.since, now)}`;
}

const TEXT_MAX = 140;
const words = (e) =>
  clip(
    redactCodes(e.text ?? "")
      .replace(/\s+/g, " ")
      .trim(),
    TEXT_MAX,
  );

/** One line per conversation or thing, newest first: `{key, at, title, sub}`. */
export function missedRows(items) {
  const threads = new Map();
  for (const e of [...items].sort((a, b) => b.at - a.at)) {
    const key =
      e.source === "notification" ? `${e.pkg}|${e.conversation}|${e.kind}` : `${e.source}|${e.at}`;
    const same = threads.get(key);
    if (same) same.n++;
    else threads.set(key, { e, key, n: 1 });
  }
  return [...threads.values()].map(({ e, key, n }) => ({ key, at: e.at, ...said(e, n) }));
}

function said(e, n) {
  const who = redactCodes(e.conversation || e.sender || "");
  switch (e.source) {
    case "call":
      return {
        title: who || "Someone",
        sub: e.kind === "missed_call" ? "Missed call" : "Call",
      };
    case "calendar":
      return { title: who || "Calendar", sub: words(e) || "On your calendar" };
    case "arrival":
      return { title: "You got home", sub: "" };
    case "screen":
      return { title: `You asked about ${e.app || "a screen"}`, sub: words(e) };
    case "jarvis":
      return {
        title: `I ${e.kind === "call" ? "called" : "wrote to"} ${who || "someone"}`,
        sub: [words(e), !e.verified && "I couldn’t confirm it."].filter(Boolean).join(" "),
      };
    default: {
      const from = e.sender && e.sender !== e.conversation ? `${e.sender}: ` : "";
      const more = n > 1 ? `${n} from ${e.app}. ` : `${e.app}. `;
      return { title: who || e.app, sub: `${more}${from}${words(e)}` };
    }
  }
}
