/**
 * Handlers for one-step Android actions (no operator loop): apps, URLs, volume,
 * system settings, clipboard, recording, screenshots, power, device controls
 * (DirectActions.kt), navigation, media playback and notifications.
 */

import type { Handler } from "./shared";
import { runPhone } from "./phone";
import { forgetLearned, forgetLearnedLine } from "../../memory/atlasSkills";

export const screenshot: Handler = (_spec, { platform }) => platform.screen.screenshot();
export const openApp: Handler = (spec, { platform }) =>
  platform.apps.open(String(spec.target ?? ""));
export const closeApp: Handler = (spec, { platform }) =>
  platform.apps.close(String(spec.target ?? ""));
export const openUrl: Handler = (spec, { platform }) =>
  platform.apps.openUrl(String(spec.url ?? ""));
export const setVolume: Handler = (spec, { platform }) =>
  platform.system.setVolume(Number(spec.level));
export const system: Handler = (spec, { platform }) =>
  platform.system.control(String(spec.target ?? ""));
export const clipboard: Handler = (_spec, { platform }) => platform.system.readClipboard();
export const record: Handler = (spec, { platform }) =>
  platform.system.record(String(spec.media), String(spec.do));

// The HUD's power sheet, by its fixed codes (no tool lowers to "power").
export const power: Handler = (spec, { platform }) => {
  const cmd = String(spec.command ?? "");
  switch (cmd) {
    case "lock":
      return platform.direct.device({ action: "lock_screen" });
    case "mute":
      return platform.direct.device({ action: "mute", value: 0 });
    case "sleep":
    case "hibernate":
      return {
        ok: false,
        summary:
          "Sleep and hibernate aren't available on Android — try locking the screen manually.",
      };
    case "shutdown":
    case "restart":
    case "logoff":
      return {
        ok: false,
        summary: "Power off and restart aren't available from the app on Android.",
      };
    default:
      return { ok: false, summary: `“${cmd}” isn't a power action.` };
  }
};

export const device: Handler = (spec, { platform }) => {
  const action = String(spec.do ?? "")
    .trim()
    .toLowerCase();
  // Brightness: an omitted level means "auto", never a silent 0%.
  const raw = spec.value;
  const value =
    action === "brightness" && (raw === undefined || raw === null || raw === "")
      ? -1
      : Number(raw ?? 0);
  return platform.direct.device({ action, value: Number.isFinite(value) ? value : 0 });
};

export const navigate: Handler = (spec, { platform }) => {
  const destination = String(spec.destination ?? "").trim();
  if (!destination) return { ok: false, summary: "Where to, sir?" };
  return platform.direct.device({
    action: "navigate",
    query: destination,
    mode: String(spec.mode ?? ""),
  });
};

export const playMedia: Handler = async (spec, deps) => {
  const query = String(spec.query ?? "").trim();
  if (!query) return { ok: false, summary: "What should I play, sir?" };
  const app = String(spec.app ?? "");
  const result = await deps.platform.direct.device({ action: "play", query, app });
  if (
    result.error !== "not_playing" ||
    deps.shouldStopPhoneTask?.() ||
    (deps.onlyTools && !deps.onlyTools.has("phone_task"))
  )
    return result;
  // Spotify may accept playFromSearch yet stay paused. Continue the SAME
  // requested play action through the existing native operator, not a blind
  // media-play key that could resume the old track and claim the new query.
  return runPhone(
    deps,
    `Play the requested media ${JSON.stringify(query)} in ${app || "the installed music app"}. ` +
      "Use the app's search and select a matching result. Verify actual playback and its title; resuming an unrelated old track does not complete this request.",
    "change",
  );
};

export const notifications: Handler = (spec, { platform }) =>
  platform.direct.readNotifications(String(spec.app ?? ""), String(spec.from ?? ""));
/** "What did I miss": the native event log (EventLog.kt), read only. */
export const missed: Handler = (spec, { platform }) => {
  const hours = Math.min(168, Math.max(1, Number(spec.hours) || 24));
  const read = platform.direct.missed;
  if (!read)
    return Promise.resolve({
      ok: false,
      summary: "The event log only runs in the Android app.",
    });
  return read(
    Date.now() - hours * 3_600_000,
    String(spec.app ?? ""),
    String(spec.from ?? ""),
    String(spec.source ?? ""),
  );
};
/** "Forget" in the event log: deletes for good, only what the user named. */
export const logForget: Handler = (spec, { platform }) => {
  const forget = platform.direct.forgetLogged;
  if (!forget)
    return Promise.resolve({ ok: false, summary: "The event log only runs in the Android app." });
  const f = {
    app: String(spec.app ?? "").trim(),
    person: String(spec.from ?? "").trim(),
    about: String(spec.about ?? "").trim(),
    source: String(spec.source ?? "").trim(),
    hours: Math.min(168, Math.max(0, Number(spec.hours) || 0)),
    all: spec.all === true,
  };
  if (!f.app && !f.person && !f.about && !f.source && !f.hours && !f.all)
    return Promise.resolve({
      ok: false,
      error: "nothing_named",
      summary: "Say what to forget: an app, a person, some words, a time span, or everything.",
    });
  // What App Atlas learned from phone tasks goes too, where it fits what was named.
  return forget(f).then(async (res) => {
    const learned = await forgetLearned(f).catch(() => ({ skills: 0, traces: 0 }));
    const line = forgetLearnedLine(learned);
    return line ? { ...res, summary: `${res.summary} ${line}` } : res;
  });
};
export const notificationAct: Handler = (spec, { platform }) =>
  platform.direct.pressNotification(
    String(spec.action ?? ""),
    String(spec.app ?? ""),
    String(spec.from ?? ""),
    spec.all === true,
  );
