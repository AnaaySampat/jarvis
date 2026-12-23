/* handWords.js — what the gestures' activities and actions (gestures/engine.ts) are called on
   the phone. */
import { ACTIONS, readerPages } from "../../gestures/engine";
import { poseLabel, RESPONSE_PRESETS, stepLines } from "../../gestures/presentation";

/** What gestures can be for, as offered; `short` is the value shown on the page. */
const FOR = [
  ["voice", "Talking to me", "Start me listening, and stop me talking"],
  ["media", "Music", "In whatever app plays it"],
  ["reading", "Reading", "Turn the pages of what I read to you"],
  ["cooking", "Following steps", "The next one, or this one again"],
  ["photo", "Photos", "I count down from three first"],
  ["routines", "An automation", "Run one you made"],
  ["phone", "This phone", "Sound, flashlight and brightness"],
  ["calls", "Your microphone", "Mute it, and turn it back on"],
  ["pc", "Slides on your PC", "While you control its screen from here"],
  ["tv", "Your TV", "Playback and volume"],
];
const RARE = {
  accessibility: ["Talking to me", "With a hold as long as you need"],
  hud: ["Pointing", "Pinch to press a button in Hands-free"],
  custom: ["My own poses", "The ones you taught me"],
};

/** Pointing and the user's own poses only when there is something to point at or use; the
 *  mode in use always, so that what is on can be read. */
export function usesFor(config) {
  const rare = Object.entries(RARE)
    .filter(
      ([mode]) =>
        mode === config.mode || mode === "hud" || (mode === "custom" && config.customPoses.length),
    )
    .map(([mode, words]) => [mode, ...words]);
  return [...FOR, ...rare].map(([value, title, sub]) => ({ value, title, sub }));
}

const DOES = {
  none: "Nothing",
  feedback: "Nothing, only shows I saw it",
  "voice.stop": "Stop talking",
  "voice.listen": "Listen to you",
  "voice.ptt": "Listen while you hold it",
  "media.toggle": "Play or pause",
  "media.mute": "Mute",
  "media.next": "Next track",
  "media.previous": "Track before",
  "media.up": "Louder",
  "media.down": "Quieter",
  "phone.flashlightOn": "Flashlight on",
  "phone.flashlightOff": "Flashlight off",
  "phone.bright": "Bright screen",
  "phone.dim": "Dim screen",
  "phone.autoBrightness": "Automatic brightness",
  "tv.toggle": "TV: play or pause",
  "tv.mute": "TV: mute",
  "tv.next": "TV: next",
  "tv.previous": "TV: before",
  "tv.up": "TV: louder",
  "tv.down": "TV: quieter",
  "pc.next": "Next slide",
  "pc.previous": "Slide before",
  "pc.toggle": "PC: play or pause",
  "pc.mute": "PC: mute",
  "pc.up": "PC: louder",
  "pc.down": "PC: quieter",
  "steps.next": "Next step",
  "steps.previous": "Step before",
  "steps.repeat": "Say the step again",
  "timer.start": "Start the timer",
  "reader.next": "Next page",
  "reader.previous": "Page before",
  "reader.speak": "Read this page to you",
  "reader.bookmark": "Bookmark this page",
  "reader.scrollDown": "Scroll down",
  "reader.scrollUp": "Scroll up",
  "routine.run": "Run the automation",
  "photo.capture": "Take a photo",
  "mic.mute": "Mute the microphone",
  "mic.unmute": "Microphone back on",
};
export const doesWhat = (action) => DOES[action] ?? ACTIONS[action] ?? DOES.none;
/** Everything a pose can be given. */
export const ALL_ACTIONS = Object.keys(ACTIONS).filter((a) => a !== "none" && a !== "feedback");

export const responseName = (config) =>
  RESPONSE_PRESETS.find((p) =>
    ["holdMs", "releaseMs", "confidence"].every((k) => config[k] === p[k]),
  )?.name ?? "Your own";

/** What the camera makes of the hand it sees, in one line. */
export function seen({ config, recognition, status, paused, blocked, listening, practice }) {
  if (status.starting) return "Opening the camera…";
  if (!status.running) return "Uses the front camera. A fist stops it.";
  if (blocked) return "Waiting until you’ve answered me";
  if (paused) return "The camera is on, gestures are paused";
  if (listening) return "Listening";
  const { pose, phase } = recognition ?? {};
  if (phase === "uncertain") return "I can’t see your hand well";
  if (phase === "neutral") return "Lower your hand";
  if (!pose || pose === "UNKNOWN") return "Show me a pose";
  if (pose === "FIST") return "A fist: I’m turning the camera off";
  if (practice) return `I see: ${poseLabel(pose, config).toLowerCase()}`;
  const action = config.bindings[config.mode][pose];
  return action && action !== "none"
    ? `${poseLabel(pose, config)}: ${doesWhat(action).toLowerCase()}`
    : `${poseLabel(pose, config)} does nothing here`;
}

export function readingLine({ config, page }) {
  const pages = readerPages(config.reader).length;
  return pages ? `You’re on page ${page + 1} of ${pages}` : "Paste text, or use my last answer";
}
export function stepsLine({ config, step }) {
  const steps = stepLines(config.steps).length;
  return steps ? `You’re on step ${step + 1} of ${steps}` : "One at a time, with timers";
}
