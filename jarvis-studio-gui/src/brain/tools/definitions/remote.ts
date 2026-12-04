/** The remote devices: the paired Windows PC and the user's TV (network ADB). */

import { int, str, type ToolDef } from "./define";

/** Every `tv_control` action; each has its handler in remote/tv.ts:runTvControl. */
export const TV_ACTIONS = [
  "play",
  "open_app",
  "pause",
  "resume",
  "toggle",
  "next",
  "previous",
  "volume_up",
  "volume_down",
  "set_volume",
  "mute",
  "power_on",
  "power_off",
  "key",
  "status",
  "cast",
  "look",
  "task",
];

/** Only offered when a PC is actually paired, so the model never reaches for a tool that
 *  can only answer "no PC is paired yet". */
const pcPaired = (f: { pcPaired: boolean }) => f.pcPaired;

/** Remote-control the PC (Phase 3 — forwarded to the Windows backend). */
export const PC_TOOLS: ToolDef[] = [
  {
    name: "pc_task",
    description:
      "Run a WHOLE task on the user's paired Windows PC (desktop apps or the " +
      "web) via the remote JARVIS. Use for anything that belongs on the " +
      "computer rather than the phone. Give the complete task. For a " +
      "screenshot of the PC/laptop use pc_screenshot.",
    params: {
      goal: str("The whole task to run on the PC."),
      kind: str(
        "Where it runs: 'browser' for anything inside a web browser " +
          "(YouTube, Gmail, a website); 'computer' for native desktop apps, " +
          "files, or Windows itself (Notepad, File Explorer, settings). " +
          "Default 'browser'.",
        ["browser", "computer"],
      ),
    },
    required: ["goal"],
    offered: pcPaired,
    lower: (a) => ({
      type: "pc_task",
      goal: a.goal ?? "",
      kind: a.kind === "computer" ? "computer" : "browser",
    }),
  },
  {
    name: "pc_screenshot",
    description:
      "Capture a screenshot of the paired Windows PC/laptop and show it on this phone. " +
      "The screen-capture approval is answered on this phone. Use this instead of " +
      "take_screenshot when the user means their PC/laptop screen.",
    offered: pcPaired,
    // A PC task with a fixed goal: it runs, and is journaled, as one.
    lower: () => ({ type: "pc_task", goal: "take a screenshot", kind: "computer" }),
  },
  {
    name: "wake_pc",
    description:
      "Switch the user's PC on when it's asleep or shut down (Wake-on-LAN), e.g. 'turn " +
      "on my PC'. Also when a pc_task failed because the PC couldn't be reached: wake " +
      "it, then retry. Works only from the same home network as the PC.",
    offered: pcPaired,
    lower: () => ({ type: "wake_pc" }),
  },
];

/** The user's TV (network ADB, see remote/tv.ts). Offered only when one is set up. */
export const TV_TOOLS: ToolDef[] = [
  {
    name: "tv_control",
    description:
      "Control the user's TV (an Android TV on the home Wi-Fi). Use for anything about " +
      "'the TV' or 'on my TV' — never the phone tools. 'play' puts a named show or " +
      "film on Netflix, or a video/music search on YouTube, and plays it. 'cast' moves " +
      "what's playing on this phone (YouTube or Netflix) to the TV at the same point " +
      "('send this to the TV'), or plays a YouTube/Netflix link there. 'look' sees " +
      "the TV's screen and answers about it ('what's on my TV?'). 'task' does a " +
      "multi-step job by sight — navigating menus, picking a particular search result, " +
      "changing a TV setting — that no other action covers. Neither can see inside " +
      "Netflix: it blocks screenshots.",
    params: {
      action: str("What to do on the TV.", TV_ACTIONS),
      target: str(
        "play: the show, film or video to put on (omit to resume). open_app: the app " +
          "name. key: a remote button — up, down, left, right, ok, back, home, next, " +
          "previous, fast forward, rewind, channel up, channel down, input, captions " +
          "(add a number to press it several times, e.g. 'down 3'). set_volume: the " +
          "level 0-100. volume_up/volume_down: how many steps (default 5). cast: a " +
          "YouTube or Netflix link, or omit for what's playing on this phone. look: the " +
          "question about the screen. task: the whole goal in plain English, e.g. 'on " +
          "YouTube, play the second result for lofi'.",
      ),
      app: str(
        "For play: 'netflix' for shows and films (default), 'youtube' for videos, music " +
          "or anything the user says is on YouTube.",
        ["netflix", "youtube"],
      ),
      season: int(
        "For play on Netflix: the season number — only when the user names a season or " +
          "episode ('season 1 episode 1', 'from the beginning' = 1). Omit to resume where " +
          "they left off.",
        1,
      ),
      episode: int("For play on Netflix: the episode number — only when the user names one.", 1),
    },
    required: ["action"],
    offered: (f) => f.tvPaired,
    lower: (a) => ({
      type: "tv_control",
      do: a.action ?? "",
      // Live (desktop, then replay.test.ts): a model names the app to open in "app".
      target: a.target || (a.action === "open_app" ? (a.app ?? "") : ""),
      app: a.app ?? "netflix",
      season: Number(a.season ?? 0),
      episode: Number(a.episode ?? 0),
    }),
  },
];
