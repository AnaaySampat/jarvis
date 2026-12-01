import type { ToolCall } from "../types";

// Only names that are an app on practically every phone: anything else ("open it", "open
// my emails", "open youtube.com") needs the model.
// ponytail: a fixed list — match Android's installed app labels if people want every app.
const OPEN_APP =
  /^(?:open|launch) (?:the )?(whatsapp|youtube music|youtube|spotify|instagram|facebook|snapchat|telegram|discord|reddit|netflix|chrome|gmail|google maps|maps|photos|gallery|camera|settings|clock|calendar|calculator|contacts|phone|messages|play store)(?: app)?$/i;

/** "turn on X", "turn X off", "X on", "enable X" → "on" / "off". */
function onOff(input: string, subject: string): "on" | "off" | undefined {
  const m = input.match(
    new RegExp(
      `^(?:(?:turn|switch) (on|off) (?:the |my )?${subject}|(?:turn|switch) (?:the |my )?${subject} (on|off)|${subject} (on|off)|(enable|disable) (?:the |my )?${subject})$`,
    ),
  );
  if (!m) return undefined;
  return (m[1] || m[2] || m[3] || (m[4] === "enable" ? "on" : "off")) as "on" | "off";
}

// [subject, action when on, action when off]
const SWITCHES: [string, string, string][] = [
  ["(?:flash ?light|torch)", "flashlight_on", "flashlight_off"],
  ["(?:do not disturb|dnd)(?: mode)?", "dnd_on", "dnd_off"],
  ["(?:auto[- ]?rotat(?:e|ion)|screen rotation)", "auto_rotate_on", "auto_rotate_off"],
  ["silent mode", "ringer_silent", "ringer_normal"],
  ["(?:vibrate|vibration) mode", "ringer_vibrate", "ringer_normal"],
];

// One-step phone actions with no on/off. MEDIA ones are skipped while a TV is paired:
// then "pause" and "next" are about the TV (index.ts PAIRED TV).
const ACTIONS: [RegExp, string][] = [
  [/^lock (?:my |the )?(?:phone|screen|device)$/, "lock_screen"],
  [/^(?:put|set|switch) (?:my |the )?phone (?:on|to|in)(?:to)? silent(?: mode)?$/, "ringer_silent"],
  [
    /^(?:put|set|switch) (?:my |the )?phone (?:on|to|in)(?:to)? vibrat(?:e|ion)(?: mode)?$/,
    "ringer_vibrate",
  ],
  [
    /^(?:put|set|switch) (?:my |the )?phone (?:back )?(?:on|to)(?: normal| ring| sound)(?: mode)?$/,
    "ringer_normal",
  ],
];
const MEDIA: [RegExp, string][] = [
  [/^(?:pause|stop) (?:the |my )?(?:music|song|playback)$/, "media_pause"],
  [/^(?:resume|unpause|continue) (?:the |my )?(?:music|song|playback)$/, "media_play"],
  [/^(?:(?:play|go to) (?:the )?next|next|skip(?: the| this)?) (?:song|track)$/, "media_next"],
  [
    /^(?:(?:play|go (?:back )?to) (?:the )?previous|previous|go back a) (?:song|track)$/,
    "media_previous",
  ],
  [/^(?:turn (?:the )?volume up|turn up the volume|volume up)$/, "volume_up"],
  [/^(?:turn (?:the )?volume down|turn down the volume|volume down)$/, "volume_down"],
];

// "Call …" words that are not someone to call, or that make it a request for later.
const NOT_A_NAME =
  /^(?:it|me|us|them|him|her|back|off|that|this|the|a|an|someone|somebody|anyone)$|^(?:later|tomorrow|tonight|when|after|before|at|in|and|then|about|if|of|for)$/;

function call(said: string): ToolCall | undefined {
  const m = said.match(/^(?:call|dial) (?:my )?(.+?)( on whatsapp)?$/i);
  if (!m) return undefined;
  const words = m[1].split(" ");
  if (
    words.length > 3 ||
    words.some((w) => !/^[\p{L}\d'+-]+$/u.test(w) || NOT_A_NAME.test(w.toLowerCase()))
  )
    return undefined;
  return {
    id: "direct",
    name: "call_contact",
    args: { to: m[1], app: m[2] ? "whatsapp" : "phone" },
  };
}

function alarm(input: string): ToolCall | undefined {
  const m = input.match(
    /^(?:(?:set|create|make) (?:an |my |the )?alarm (?:for|at)|wake me(?: up)? at) (\d{1,2})(?:[:.](\d{2}))? ?([ap])\.?m\.?$/,
  );
  if (!m) return undefined;
  const hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return undefined;
  return {
    id: "direct",
    name: "set_alarm",
    args: { hour: (hour % 12) + (m[3] === "p" ? 12 : 0), minute },
  };
}

/**
 * Anchored whole-command grammar. Ambiguous, relative and compound requests use the model.
 * `tv`: a TV is paired, so media words are left to the model (they may mean the TV).
 */
export function directCommand(
  text: string,
  { tv = false }: { tv?: boolean } = {},
): ToolCall | undefined {
  const said = text
    .trim()
    .replace(/’/g, "'")
    .replace(/^(?:hey )?jarvis[,.:!]? +/i, "")
    .replace(/^please,? /i, "")
    // "Can you …?" is the same request asked politely; a bare "…?" stays a question.
    .replace(/^(?:can|could|would|will) you (?:please )?(.+?)\??$/i, "$1")
    .replace(/[.!]$/, "")
    .replace(/,? please$/i, "")
    .replace(/ for me$/i, "");
  const input = said.toLowerCase();
  const volume = input.match(
    /^(?:set|change) (?:the |my )?(?:media )?volume to (\d{1,3})(?:%| percent)?$/,
  );
  if (volume) {
    const level = Number(volume[1]);
    if (level <= 100) return { id: "direct", name: "set_volume", args: { level } };
  }
  const timer = input.match(
    /^(?:set|start) (?:a |the )?timer for ([1-9]\d{0,6}) (seconds?|minutes?|hours?)$/,
  );
  if (timer) {
    const seconds =
      Number(timer[1]) * (/^hour/.test(timer[2]) ? 3600 : /^minute/.test(timer[2]) ? 60 : 1);
    if (seconds <= 2147483647) return { id: "direct", name: "set_timer", args: { seconds } };
  }
  for (const [subject, on, off] of SWITCHES) {
    const state = onOff(input, subject);
    if (state)
      return { id: "direct", name: "device_control", args: { action: state === "on" ? on : off } };
  }
  for (const [pattern, action] of tv ? ACTIONS : [...ACTIONS, ...MEDIA]) {
    if (pattern.test(input)) return { id: "direct", name: "device_control", args: { action } };
  }
  if (/^(?:what's the time|what is the time|what time is it)(?: now| right now)?\??$/.test(input))
    return { id: "direct", name: "get_time", args: {} };
  if (
    /^(?:what's|what is) (?:the date|today's date)(?: today)?\??$|^what day is (?:it|today)(?: today)?\??$/.test(
      input,
    )
  )
    return { id: "direct", name: "get_day", args: {} };
  const app = said.match(OPEN_APP);
  if (app) return { id: "direct", name: "open_application", args: { name: app[1] } };
  return alarm(input) ?? call(said);
}
