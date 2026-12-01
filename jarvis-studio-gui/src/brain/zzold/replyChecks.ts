import type { ChatMessage, ToolResult } from "../types";
/** An action-shaped request. Port of groq_bridge.py `_ACTIONY_RE`. */
const ACTIONY_RE = new RegExp(
  "\\b(open|close|launch|start|stop|play|pause|search|google|set|turn|mute|" +
    "unmute|volume|screenshot|capture|record|remind|reminder|timer|schedule|" +
    "shut\\s*down|shutdown|restart|reboot|sleep|lock|delete|remember|forget|click|" +
    "type|scroll|browse|browser|navigate|go\\s+to|show|hide|expand|collapse|" +
    "clear|wipe|empty|reset|watch|find|look\\s+up|check|visit|buy|order|book|" +
    "generate|create|make|draw|read|list|directions|news|weather|nearby|" +
    "change|switch|adjust|recolou?r|colou?r|rename|move|swap|increase|decrease|" +
    "raise|lower|enable|disable|toggle|customi[sz]e|dim|brighten|resize|" +
    "rearrange|update|edit|apply|" +
    // Media follow-ups. Live 2026-09-30: "Resume" got "Resumed — back to Arcane on
    // Netflix" with no tool call (and the wrong show), and neither word was listed.
    "resume|unpause|skip|rewind|fast\\s*forward|louder|quieter|" +
    // Messaging and calls. Live 2026-10-18: "can you reply to <contact>'s notification by
    // saying …" got "I've sent the reply" with no tool call — none of these were listed.
    "send|message|text|reply|respond|answer|call|dial|ring|whatsapp|sms|email|forward|share|post)\\b",
  "i",
);

/** A reply asserting the deed is done. Port of main.py `_COMPLETION_CLAIM_RE`: kept
 *  to completion-claim verbs so Q&A that merely mentions a command word passes. */
const COMPLETION_CLAIM_RE = new RegExp(
  "(?:\\bi['’]?ve\\b|\\bi have\\b|\\bdone\\b|\\ball set\\b|\\bconsider it done\\b|" +
    "\\bright away\\b|\\bas you wish\\b|\\bhere you go\\b|\\bthere you go\\b|\\bon it\\b|" +
    "\\b(?:is|are|it['’]?s)\\s+now\\b|" +
    "\\b(?:set|changed|changing|switched|switching|turned|turning|toggled|toggling|" +
    "opened|opening|closed|closing|started|starting|stopped|stopping|" +
    "launched|launching|played|playing|paused|pausing|muted|muting|unmuted|" +
    "unmuting|created|creating|made|making|generated|generating|enabled|enabling|" +
    "disabled|disabling|adjusted|adjusting|updated|updating|applied|applying|" +
    "recolou?red|recolou?ring|moved|moving|hidden|hiding|shown|showing|" +
    "resumed|resuming|unpaused|skipped|skipping|rewound|rewinding|" +
    "sent|sending|messaged|messaging|texted|texting|replied|replying|calling|called|" +
    "dial(?:l)?ing|dial(?:l)?ed|forwarded|forwarding|shared|sharing|posted|posting|" +
    "routing|routed|navigating|navigated|heading)\\b|" +
    // A reply that opens with an acknowledgement and asks nothing is a claim too.
    // Live 2026-10-18: "increase the volume" → "OK." and "set a route to …" → "Got it —
    // routing you to …", both with no tool call. "OK — for what time?" is a question.
    "^\\s*(?:ok(?:ay)?|sure(?: thing)?|got it|will do|alright|certainly|of course|understood)" +
    "\\b(?![^?]*\\?))",
  "i",
);

/**
 * "Said it did it but didn't": an action-shaped request, no tool ran this turn, and
 * a reply that claims the deed is done. Live 2026-09-23: Groq gpt-oss-120b answered
 * a phone task with "I've opened Android's Accessibility settings…" and no tool
 * call — a copy of an earlier (true) assistant turn in the history it was sent.
 */
export function claimedWithoutActing(userText: string, reply: string, ranTools: boolean): boolean {
  // Rendering requested text/visuals IS the work. Keep real-world action claims
  // guarded even in a mixed request such as "draft a table and email it".
  const inlineContent =
    /\b(chart|table|flowchart|diagram|draft|poem|story|essay|outline|schedule)\b/i.test(userText) &&
    !/\b(send|save|publish|post|call|dial|open|close|launch|delete|remember|forget|remind|alarm|timer|calendar|install|download|upload)\b|\bschedule\s+(a|an|my|this|the)\b|(?:^|\b(?:and|then|also|please)\s+)(?:email|forward|share|text|message)\b/i.test(
      userText,
    );
  if (
    inlineContent &&
    !/\b(sent|saved|published|posted|called|dialled|deleted|installed|uploaded)\b/i.test(reply)
  )
    return false;
  return !ranTools && ACTIONY_RE.test(userText) && COMPLETION_CLAIM_RE.test(reply);
}

const CLAIM_CHECK_NOTE =
  "(Automatic check, not from the user.) Your reply said something was done, but you " +
  "called no tool in this turn, so nothing has happened. If the request needs an " +
  "action, call the right tool now. Otherwise answer without saying you did anything.";

const words = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** What tools returned on earlier turns: the results history replays (conversation.ts
 *  withToolTrace) before the current request. */
export function pastResults(messages: ChatMessage[]): string[] {
  const request = messages.map((m) => m.role).lastIndexOf("user");
  return messages
    .slice(0, request)
    .filter((m) => m.role === "tool")
    .map((m) => {
      try {
        return String((JSON.parse(m.content) as { summary?: unknown }).summary ?? "");
      } catch {
        return "";
      }
    })
    .filter((s) => words(s).trim().length >= 6);
}

/**
 * "Repeated an earlier result instead of acting": no tool ran this turn, yet the reply
 * contains what a tool returned on an earlier one. Checked against the real results, not a
 * word list. Live 2026-11-29: "I need the torch off now" got "Flashlight off." and "switch
 * off the torch" got an old failure quoting "Flashlight on.", both with nothing run.
 */
export function restatesPastResult(reply: string, past: string[], ranTools: boolean): boolean {
  const said = words(reply);
  return !ranTools && past.some((result) => said.includes(words(result)));
}

const NO_ATTEMPT_NOTE =
  "(Automatic check, not from the user.) You called no tool in this turn, so nothing was " +
  "tried: that wording describes an earlier request, not this one. If this request needs an " +
  "action, call the right tool now. Otherwise answer it plainly.";

/** A request about the user's own phone — its settings, its state, an app on it. It used
 *  to need "on my phone"/"my phone's", so "what model is my phone?" or "what's my battery
 *  at?" got no recheck — the phrasings a fallback model is likeliest to answer from memory. */
const PHONE_REF_RE = new RegExp(
  "\\b(?:my|this) (?:phone|device)\\b|\\b(?:on|in|from) the phone\\b|\\b(?:in|from) (?:the )?settings\\b|" +
    "\\bin the [\\w ]{1,20}? app\\b|\\bandroid version\\b|" +
    "\\bmy (?:battery|storage|wi-?fi|bluetooth|ringtone|wallpaper|screen timeout|uptime|data usage)\\b|" +
    // What's showing changes minute to minute. Live 2026-10-18: "can you check my
    // notifications?" got "there are none" from the previous turn, with no tool call.
    "\\b(?:my|any|new|unread) (?:notifications?|messages|texts|missed calls)\\b",
  "i",
);

/**
 * "Answered about the phone without looking": the user asked about their phone and the
 * reply came with no tool call. Live 2026-09-26, on a fallback chat model: "Android 14"
 * for a phone on 16, and an uptime of "3 hours 29 minutes" for one up almost four days.
 */
export function answeredPhoneWithoutLooking(userText: string, ranTools: boolean): boolean {
  return !ranTools && PHONE_REF_RE.test(userText);
}

/** A question or request about the TV. Live 2026-10-19 on a fallback model (Groq
 *  qwen3.8-27b): "what's on my TV right now?" got "there's nothing playing on the TV"
 *  with no tool call, while the TV wasn't even reachable. */
const TV_REF_RE = /\b(?:my|the) (?:tv|television)\b/i;

/** "Answered about the TV without looking" — the TV twin of the phone check below. */
export function answeredTvWithoutLooking(userText: string, ranTools: boolean): boolean {
  return !ranTools && TV_REF_RE.test(userText);
}

/** What the tools returned, when the model can't be asked to put it in words. */
export function partialReply(results: ToolResult[]): string {
  const said = results
    .filter((r) => r.summary?.trim())
    .slice(-3)
    .map(
      (r) =>
        `${r.ok ? "" : "(failed) "}${r.summary.trim().slice(0, 800)}${r.summary.trim().length > 800 ? "…" : ""}`,
    );
  return said.length
    ? `I couldn't finish all of that, sir. Here's what I did get: ${said.join(" — ")}`
    : "I worked on that but couldn't fully finish it.";
}
