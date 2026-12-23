/* What the home screen says and runs, apart from how it looks: the readiness rows (what a
   request depends on), running a routine, and the greeting and weather in words. */

import { SKY_CODES, STORM_CODES } from "../brain/wmoCodes";

const PC_READOUT = {
  idle: ["Not paired", "off"],
  connecting: ["Connecting…", "off"],
  online: ["Online", "on"],
  offline: ["Offline", "off"],
  unauthorized: ["Pairing rejected", "warn"],
};

/** Under this, on battery, the 3D background stops drawing (the HUD's other motion stays). */
export const LOW_BATTERY_PCT = 20;
/** The phone is low and not charging. An unknown level (null) is not low. */
export function lowBattery(d) {
  return d?.batteryPct != null && d.batteryPct < LOW_BATTERY_PCT && !d.charging;
}

/** "Hey Jarvis" is actually listening: switched on, and a key that can transcribe (Groq or
 *  Vertex; useVoice only starts the engine with one). */
export function wakeActive(sysInfo = {}) {
  return (
    sysInfo.wake_word !== false && Boolean(sysInfo.has_groq_key || sysInfo.has_vertex_sa)
  );
}

/** What a request depends on, one row each; `need`/`why`/`go` word the ones that can need the
 *  user (the phone home's card: "App control is off", and what allowing it is for).
 *  `problem` ("nokey", "offline") is there when JARVIS can't answer at all. */
export function readinessRows({
  sysInfo = {},
  appControlOn,
  pcConfig,
  pcState,
  tvConfig,
  onOpenSettings,
  onOpenRemote,
  onOpenAppControl,
  offline = false,
  onOpenNetwork,
}) {
  const wake = wakeActive(sysInfo);
  // Only once the Keystore keys are read (undefined until then): no false alarm at launch.
  const noProvider = sysInfo.needs_setup === true;
  const ranked = sysInfo.routing?.models?.length ?? 0;
  const pinned = sysInfo.model_override !== "auto" && sysInfo.model_override;
  const [pcText, pcTone] = pcConfig ? PC_READOUT[pcState] || PC_READOUT.offline : PC_READOUT.idle;
  const rows = [
    {
      icon: "mic",
      label: "Voice",
      value: wake ? "Wake word on" : "Mic button only",
      tone: wake ? "on" : "off",
      onClick: () => onOpenSettings("voice"),
    },
    {
      icon: "hand",
      label: "App control",
      value: appControlOn == null ? "Checking…" : appControlOn ? "On" : "Off, tap to allow",
      tone: appControlOn ? "on" : appControlOn === false ? "warn" : "off",
      onClick: onOpenAppControl,
      need: "App control is off",
      why: "Allow it so I can tap and type in other apps",
      go: "Allow",
    },
    {
      icon: "spark",
      label: "Model",
      value: noProvider
        ? "No AI provider"
        : offline
          ? "Offline"
          : pinned || (ranked ? `Auto · ${ranked} models` : "Auto"),
      // Only "warn" rows reach the home screen (the phone's notes, the Needs-you card).
      tone: noProvider || offline ? "warn" : "on",
      onClick:
        offline && !noProvider && onOpenNetwork
          ? onOpenNetwork
          : () => onOpenSettings(noProvider ? "keys" : "models"),
      ...(noProvider ? { problem: "nokey" } : offline ? { problem: "offline" } : {}),
      need: noProvider ? "No AI provider is set up" : "You're offline, so I can't answer",
      why: noProvider ? "Add a key" : "Open Wi-Fi settings",
      go: noProvider ? "Add a key" : "Wi-Fi",
    },
    {
      icon: "monitor",
      label: "PC",
      value: pcText,
      tone: pcTone,
      onClick: onOpenRemote,
      need: "Your PC rejected the pairing",
      why: "Pair it again",
      go: "Pair again",
    },
    {
      icon: "tv",
      label: "TV",
      value: tvConfig ? tvConfig.model || "Set up" : "Not set up",
      tone: tvConfig ? "on" : "off",
      onClick: onOpenRemote,
    },
  ];
  return rows;
}

/** Run a saved routine the way a timed one runs: its steps become an ordinary turn
 *  (routines.ts), so each step still reports its own real result. */
export async function runRoutine(runAction, onSend, name) {
  const res = await runAction({ type: "routine", do: "run", name });
  // Named as the routine it runs, as every other routine run is: its steps aren't the
  // user's words (the nightly digest, "when I mention…" reminders), and a "when I run
  // <routine>" reminder fires on it.
  if (res?.ok) onSend(res.summary, `Run ${name}`, undefined, false, { routine: name });
  return res;
}

export function greeting(h) {
  return h < 5
    ? "Good evening"
    : h < 12
      ? "Good morning"
      : h < 17
        ? "Good afternoon"
        : "Good evening";
}

/** The weather as one sentence: "It's 25° and overcast in Mumbai." */
export function weatherLine(w) {
  if (w?.temp == null || !Number.isFinite(Number(w.temp))) return "";
  const t = `${Math.round(Number(w.temp))}°`;
  const city = w.location && w.location !== "—" ? w.location.split(",")[0].trim() : "";
  const where = city ? ` in ${city}` : "";
  const c = String(w.condition || "")
    .trim()
    .toLowerCase();
  if (!c || c === "—") return `It's ${t}${where}.`;
  // Which way the sentence goes is the WMO code's, never the condition's words: the sky
  // is described ("and overcast"), anything falling comes "with" it.
  const code = w.code == null ? NaN : Number(w.code);
  if (SKY_CODES.has(code)) return `It's ${t} and ${c}${where}.`;
  return `It's ${t}${where}, with ${STORM_CODES.has(code) ? "thunderstorms" : c}.`;
}
