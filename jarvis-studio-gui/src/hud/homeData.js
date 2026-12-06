/* What the home screen says and runs, apart from how it looks: the readiness rows (what a
   request depends on), running a routine, and the greeting and weather in words. */

const PC_READOUT = {
  idle: ["Not paired", "off"],
  connecting: ["Connecting…", "off"],
  online: ["Online", "on"],
  offline: ["Offline", "off"],
  unauthorized: ["Pairing rejected", "warn"],
};

/** What a request depends on, one row each; `need`/`go` word the ones that can need the user
 *  (the phone home shows those as a line: "App control is off" … "Allow"). */
export function readinessRows({
  sysInfo = {},
  appControlOn,
  pcConfig,
  pcState,
  tvConfig,
  onOpenSettings,
  onOpenRemote,
  onOpenAppControl,
}) {
  const wake = sysInfo.wake_word !== false;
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
      go: "Allow",
    },
    {
      icon: "spark",
      label: "Model",
      value: pinned || (ranked ? `Auto · ${ranked} models` : "Auto"),
      tone: "on",
      onClick: () => onOpenSettings("models"),
    },
    {
      icon: "monitor",
      label: "PC",
      value: pcText,
      tone: pcTone,
      onClick: onOpenRemote,
      need: "Your PC rejected the pairing",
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
  if (res?.ok) onSend(res.summary, `Run ${name}`);
  return res;
}

export function greeting(h, language = "en") {
  const it = language === "it";
  return h < 5
    ? it
      ? "Buonasera"
      : "Good evening"
    : h < 12
      ? it
        ? "Buongiorno"
        : "Good morning"
      : h < 17
        ? it
          ? "Buon pomeriggio"
          : "Good afternoon"
        : it
          ? "Buonasera"
          : "Good evening";
}

// The weather's conditions (wmoCodes.ts) are either a description or a thing that's falling.
const DESCRIBES = /^(clear|mainly clear|partly cloudy|overcast)$/;

// The same twenty descriptions wmoCodes.ts can produce, in Italian. A phrase missing
// here keeps its English word rather than dropping the condition from the sentence.
const WMO_IT = {
  clear: "sereno",
  "mainly clear": "poco nuvoloso",
  "partly cloudy": "parzialmente nuvoloso",
  overcast: "coperto",
  fog: "nebbia",
  "rime fog": "nebbia con brina",
  "light drizzle": "pioviggine leggera",
  drizzle: "pioviggine",
  "dense drizzle": "pioviggine intensa",
  "light rain": "pioggia leggera",
  rain: "pioggia",
  "heavy rain": "pioggia forte",
  "freezing rain": "pioggia gelata",
  "light snow": "neve leggera",
  snow: "neve",
  "heavy snow": "neve abbondante",
  "snow grains": "neve granulosa",
  showers: "rovesci",
  "violent showers": "rovesci violenti",
  "snow showers": "rovesci di neve",
  thunderstorm: "temporale",
};
const DESCRIBES_IT =
  /^(sereno|poco nuvoloso|parzialmente nuvoloso|coperto|nebbia|nebbia con brina)$/;

/** The weather as one sentence: "It's 25° and overcast in Mumbai." (Italian when asked.) */
export function weatherLine(w, language = "en") {
  if (w?.temp == null || !Number.isFinite(Number(w.temp))) return "";
  const t = `${Math.round(Number(w.temp))}°`;
  const city = w.location && w.location !== "—" ? w.location.split(",")[0].trim() : "";
  const italian = language === "it";
  const where = city ? (italian ? ` a ${city}` : ` in ${city}`) : "";
  const english = String(w.condition || "")
    .trim()
    .toLowerCase();
  if (!english || english === "—") return italian ? `Sono ${t}${where}.` : `It's ${t}${where}.`;
  const c = italian ? WMO_IT[english] || english : english;
  if (italian) {
    return DESCRIBES_IT.test(c) ? `Sono ${t} e ${c}${where}.` : `Sono ${t}${where}, con ${c}.`;
  }
  if (DESCRIBES.test(c)) return `It's ${t} and ${c}${where}.`;
  return `It's ${t}${where}, with ${c === "thunderstorm" ? "thunderstorms" : c}.`;
}
