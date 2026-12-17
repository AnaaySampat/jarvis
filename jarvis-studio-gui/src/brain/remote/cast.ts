/**
 * Google Cast and "put this on the TV" (MASTERPLAN idea 12, docs/DEVICES.md ▸ Google Cast).
 *
 * The user's TV is now either the Android TV over network ADB (remote/tv.ts) or a Cast
 * device they picked under Remote PC & TV ▸ Cast (any Chromecast, Google TV or Cast-enabled
 * TV), or both. `tv_control` goes to whichever they have; with both, ADB keeps priority
 * unless the request names the Cast device (core `remote.cast_choose_route`).
 *
 * "This" (`what: "this"`, or a cast with no link) is, in order: an http(s) link on the
 * screen the user was looking at (assistScreen.ts), the last link shared to JARVIS
 * (ShareInbox.kt), the newest thing JARVIS made in this chat that has a link (a QR code's
 * picture). All of that text is untrusted: only a link is taken out of it, in the Rust
 * core (`remote.cast_pick_this`), and nothing in it is read as an instruction.
 *
 * Every cast, Cast or ADB, waits for the device approval first (remote/deviceApproval.ts).
 * Success is the device's own read-back (CastClient.kt): PLAYING / BUFFERING in its media
 * status, or for YouTube its YouTube app running. The pure decisions are Rust
 * (`core/src/remote/cast.rs`); this file keeps the effects and the state.
 */

import { coreCall } from "../core";
import type { ActionSpec, ToolResult } from "../types";
import { screenForThis } from "../assistScreen";
import {
  castDiscover,
  castMedia,
  castPlay,
  castStatus,
  castStop,
  type CastDevice,
  type CastPlayArgs,
  type CastReply,
  type CastTarget,
} from "../platform/cast";
import type { PhoneMedia } from "./tv";

// ── The pure decisions (core/src/remote/cast.rs) ──────────────────────────────────

export interface CastPlan {
  ok: boolean;
  /** `youtube` or `media`; "" when it can't be cast. */
  receiver: string;
  app_id: string;
  kind: string;
  content_type: string;
  url: string;
  video_id: string;
  start_s: number;
  summary: string;
}

export interface MadeMedia {
  url: string;
  title: string;
  /** image / video / audio / "". */
  kind: string;
}

export interface ThisSources {
  screen: string;
  screen_label: string;
  shared: string;
  made: MadeMedia[];
  /** `cast` or `adb`: which links play. */
  route: "cast" | "adb";
}

export interface ThisPick {
  found: boolean;
  url: string;
  from: "" | "screen" | "shared" | "made";
  title: string;
  hint: string;
  summary: string;
}

export type TvRoute = "adb" | "cast" | "none";

/** Every http(s) link in untrusted text, cleaned, in order. */
export function urlsIn(text: string, limit = 10): string[] {
  return coreCall("remote.cast_urls_in", text ?? "", limit);
}

/** Which receiver plays `url` on a Cast device, or why none does. */
export function castPlan(url: string, hint = ""): CastPlan {
  return coreCall("remote.cast_plan", url ?? "", hint ?? "");
}

/** What "this" is, from the screen, a share and what JARVIS made. */
export function pickThis(sources: ThisSources): ThisPick {
  return coreCall("remote.cast_pick_this", sources);
}

/** ADB, Cast or none: ADB first unless `device` names the Cast device. */
export function chooseRoute(hasAdb: boolean, castName: string, device: string): TvRoute {
  return coreCall("remote.cast_choose_route", hasAdb, castName ?? "", device ?? "");
}

// ── The chosen Cast device ─────────────────────────────────────────────────────────

/** The Cast device the user picked (Settings), as the brain gets it. */
export interface CastTv extends CastDevice {
  /** Called with the device's new address when it was found again somewhere else. */
  moved?: (device: CastDevice) => void;
}

/** Whether the user has a TV of either kind. */
export function hasTv(d: { tv?: unknown; castTv?: unknown }): boolean {
  return d.tv != null || d.castTv != null;
}

// ── "This": what was read, shared and made lately (memory only) ───────────────────

// ponytail: 30 minutes and five items, the same guess as assistScreen's KEEP_MS.
export const THIS_KEEP_MS = 30 * 60_000;
const MADE_KEEP = 5;
const SHARED_CAP = 2_000;

let made: Array<MadeMedia & { at: number }> = [];
let shared: { text: string; at: number } | null = null;

/** A link shared to JARVIS from another app just arrived (useAutoTurns). Untrusted text. */
export function noteShared(text: string, now = Date.now()): void {
  const t = String(text ?? "").slice(0, SHARED_CAP);
  shared = t.trim() ? { text: t, at: now } : shared;
}

/** The last share, if it came in the last THIS_KEEP_MS. */
export function lastShared(now = Date.now()): string {
  return shared && now - shared.at < THIS_KEEP_MS ? shared.text : "";
}

/**
 * dispatch.ts calls this after every action: a result that made something with an http(s)
 * link (`data.imageUrl` of a QR code or a picture, or a tool's `data.mediaUrl`) is kept as
 * something "this" may mean. A plain `data.url` (a page looked up) is not something made.
 * Observer only; never throws.
 */
export function noteMade(spec: ActionSpec, result: ToolResult, now = Date.now()): void {
  try {
    if (!result.ok || !result.data || typeof result.data !== "object") return;
    const data = result.data as Record<string, unknown>;
    const pick = (["imageUrl", "mediaUrl"] as const).find(
      (k) => typeof data[k] === "string" && /^https?:\/\//i.test(data[k] as string),
    );
    if (!pick || spec.type === "tv_control") return;
    const url = data[pick] as string;
    const title =
      spec.type === "qr_code"
        ? "the QR code"
        : typeof data.title === "string" && data.title.trim()
          ? data.title.trim().slice(0, 80)
          : pick === "imageUrl"
            ? "the picture I made"
            : "what I made";
    const kind = pick === "imageUrl" ? "image" : typeof data.kind === "string" ? data.kind : "";
    made = [{ url, title, kind, at: now }, ...made.filter((m) => m.url !== url)].slice(
      0,
      MADE_KEEP,
    );
  } catch {
    /* an observer never fails the action it watched */
  }
}

/** What JARVIS made lately with a link, newest first. */
export function madeMedia(now = Date.now()): MadeMedia[] {
  made = made.filter((m) => now - m.at < THIS_KEEP_MS);
  return made.map(({ url, title, kind }) => ({ url, title, kind }));
}

/** Everything kept is dropped (tests). */
export function forgetThis(): void {
  made = [];
  shared = null;
}

/** "This", gathered now from the screen, the last share and what was made. */
export function resolveThis(route: "cast" | "adb", now = Date.now()): ThisPick {
  const screen = screenForThis(now);
  return pickThis({
    screen: screen?.text ?? "",
    screen_label: screen?.label ?? "",
    shared: lastShared(now),
    made: madeMedia(now),
    route,
  });
}

/** True when the request means "this" rather than a named link: `what: "this"`, the
 *  word itself as the target, or a cast with nothing named. */
export function meansThis(target: string, what: string): boolean {
  const t = target.trim().toLowerCase();
  return what.trim().toLowerCase() === "this" || t === "" || t === "this" || t === "it";
}

// ── Running tv_control on a Cast device ────────────────────────────────────────────

export interface CastEnv {
  discover: typeof castDiscover;
  play: typeof castPlay;
  status: typeof castStatus;
  stop: typeof castStop;
  media: typeof castMedia;
  /** What's playing on the phone (DirectActions.mediaNow), for a cast with nothing else. */
  phoneMedia?(): Promise<PhoneMedia>;
  /** A YouTube video's title + channel → its id (remote/tv.ts findYoutubeVideo). */
  findYoutube?(title: string, channel: string): Promise<{ id: string } | { error: string }>;
  /** The device approval (remote/deviceApproval.ts approveDeviceAct, bound to the deps). */
  approve(act: {
    title: string;
    body: string;
    reason: string;
    targetLabel: string;
  }): Promise<{ ok: true } | { ok: false; result: ToolResult }>;
  now?: () => number;
}

export const nativeCast: Pick<CastEnv, "discover" | "play" | "status" | "stop" | "media"> = {
  discover: castDiscover,
  play: castPlay,
  status: castStatus,
  stop: castStop,
  media: castMedia,
};

/** What the Cast device can do; anything else needs the ADB TV. */
const CAST_ACTIONS = new Set([
  "cast",
  "play",
  "pause",
  "resume",
  "toggle",
  "play_pause",
  "stop",
  "status",
]);

const KIND_WORD: Record<string, string> = {
  youtube: "the video",
  video: "the video",
  audio: "the audio",
  image: "the picture",
};

/** The device answered from another address (DHCP gave it a new one): find it again by
 *  its id, once, and remember where it is now. */
async function reachable<T extends CastReply>(
  tv: CastTv,
  env: CastEnv,
  run: (target: CastTarget) => Promise<T>,
): Promise<T> {
  const first = await run({ host: tv.host, port: tv.port });
  if (first.ok || first.error !== "unreachable") return first;
  const found = await env.discover(3_000);
  const again = found.devices.find((d) => d.id === tv.id);
  if (!again || (again.host === tv.host && again.port === tv.port)) return first;
  tv.moved?.(again);
  return run({ host: again.host, port: again.port });
}

function result(r: CastReply, summary: string): ToolResult {
  return r.ok
    ? { ok: true, summary }
    : { ok: false, summary: r.summary || summary, error: r.error };
}

/**
 * Cast "this", or a named link, to the Cast device: resolve it, plan the receiver, ask the
 * device approval, play, and say only what the device read back.
 */
export async function castToCastTv(
  tv: CastTv,
  target: string,
  what: string,
  env: CastEnv,
): Promise<ToolResult> {
  const name = tv.name || "the Cast device";
  let url = "";
  let title = "";
  let hint = "";
  let startS = -1;
  const named = urlsIn(target, 1)[0];
  if (named) {
    url = named;
    title = "that link";
  } else if (meansThis(target, what)) {
    const pick = resolveThis("cast", env.now?.());
    if (pick.found) {
      url = pick.url;
      title = pick.title;
      hint = pick.hint;
    } else {
      // Nothing on screen, shared or made: what's playing on the phone, if it's YouTube.
      const phone = await youtubeOnPhone(env);
      if ("error" in phone) {
        return { ok: false, summary: pick.summary + (phone.error ? ` ${phone.error}` : "") };
      }
      url = `https://youtu.be/${phone.id}`;
      title = `“${phone.title}” (playing on this phone)`;
      startS = phone.startS;
    }
  } else {
    return {
      ok: false,
      summary: `On ${name} I can play a link (a YouTube video, a video, song or picture), but I can't search for “${target.trim()}” there.`,
    };
  }
  const plan = castPlan(url, hint);
  if (!plan.ok) return { ok: false, summary: plan.summary };
  const yes = await env.approve({
    title: `Put this on ${name}?`,
    body: title && title !== "that link" ? `${title}\n${plan.url}` : plan.url,
    reason: `show ${title || KIND_WORD[plan.kind] || "it"} on ${name}`,
    targetLabel: name,
  });
  if (!yes.ok) return yes.result;
  const args: CastPlayArgs = {
    receiver: plan.receiver,
    url: plan.url,
    contentType: plan.content_type,
    videoId: plan.video_id,
    title: title && !title.startsWith("the link") && title !== "that link" ? title : "",
    startS: startS >= 0 ? startS : plan.start_s,
    kind: plan.kind,
  };
  const r = await reachable(tv, env, (t) => env.play(t, args));
  const shown = r.title?.trim() ? `“${r.title.trim()}”` : title || KIND_WORD[plan.kind] || "it";
  if (r.ok && r.verified === "app_running") {
    return {
      ok: true,
      summary: `YouTube is open on ${name} and I sent it the video, but ${name} didn't confirm it's playing.`,
    };
  }
  if (r.ok && r.verified === "playing") {
    return {
      ok: true,
      summary:
        plan.kind === "image" ? `Showing ${shown} on ${name}.` : `Playing ${shown} on ${name}.`,
    };
  }
  // ok without a read-back this file knows is not a success (CLAUDE.md rule 3).
  return {
    ok: false,
    summary: r.summary || `I couldn't confirm ${name} is playing it.`,
    error: r.error ?? "unverified",
  };
}

async function youtubeOnPhone(
  env: CastEnv,
): Promise<{ id: string; title: string; startS: number } | { error: string }> {
  if (!env.phoneMedia) return { error: "" };
  const now = await env.phoneMedia();
  if (!now.ok) return { error: "" };
  const title = (now.title ?? "").trim();
  const pkg = now.package ?? "";
  if (!/youtube/i.test(pkg) || !title || !env.findYoutube) {
    return {
      error: title
        ? `“${title}” is playing on the phone, but only a YouTube video can move to the TV.`
        : "",
    };
  }
  const found = await env.findYoutube(title, now.artist ?? "");
  if ("error" in found) return { error: found.error };
  return { id: found.id, title, startS: Math.floor((now.position ?? 0) / 1000) };
}

/** `tv_control` on the Cast device. */
export async function runCastControl(
  tv: CastTv,
  action: string,
  target: string,
  what: string,
  env: CastEnv,
): Promise<ToolResult> {
  const name = tv.name || "the Cast device";
  if (!CAST_ACTIONS.has(action)) {
    return {
      ok: false,
      error: "not_supported",
      summary:
        `${name} is a Google Cast device: there I can put on a link or "this", pause, resume, ` +
        `stop and say what's playing. ${action === "power_off" || action === "power_on" ? "Switching it on or off" : "That"} ` +
        "needs an Android TV set up over network ADB under Remote PC & TV.",
    };
  }
  switch (action) {
    case "cast":
      return castToCastTv(tv, target, what, env);
    case "play":
      // A link (or "this") plays; a bare play resumes; a show's name can't be searched.
      if (urlsIn(target, 1).length || what.trim().toLowerCase() === "this")
        return castToCastTv(tv, target, what, env);
      if (target.trim()) return castToCastTv(tv, target, "", env);
      return media(tv, env, "play");
    case "pause":
      return media(tv, env, "pause");
    case "resume":
      return media(tv, env, "play");
    case "toggle":
    case "play_pause": {
      const now = await reachable(tv, env, (t) => env.status(t));
      if (!now.ok) return result(now, `I couldn't reach ${name}.`);
      return media(
        tv,
        env,
        now.playerState === "PLAYING" || now.playerState === "BUFFERING" ? "pause" : "play",
      );
    }
    case "stop": {
      const r = await reachable(tv, env, (t) => env.stop(t));
      if (r.ok && r.verified === "nothing_casting")
        return { ok: true, summary: `Nothing is casting on ${name}.` };
      if (r.ok && r.verified === "stopped")
        return { ok: true, summary: `Stopped ${r.app?.trim() || "casting"} on ${name}.` };
      return {
        ok: false,
        summary: r.summary || `I couldn't confirm ${name} stopped.`,
        error: r.error,
      };
    }
    default: {
      const r = await reachable(tv, env, (t) => env.status(t));
      if (!r.ok) return result(r, `I couldn't reach ${name}.`);
      if (!r.app) return { ok: true, summary: `Nothing is casting on ${name}.` };
      const state = (r.playerState ?? "").toLowerCase();
      const playing = r.title?.trim() ? `“${r.title.trim()}”` : "";
      return {
        ok: true,
        summary:
          `${name} is showing ${r.app}` +
          (playing ? `: ${playing}` : "") +
          (state ? ` (${state === "buffering" ? "loading" : state})` : "") +
          ".",
      };
    }
  }
}

async function media(tv: CastTv, env: CastEnv, action: "pause" | "play"): Promise<ToolResult> {
  const name = tv.name || "the Cast device";
  const r = await reachable(tv, env, (t) => env.media(t, action));
  if (!r.ok)
    return {
      ok: false,
      summary: r.summary || `I couldn't confirm that on ${name}.`,
      error: r.error,
    };
  const thing = r.title?.trim() ? `“${r.title.trim()}”` : "it";
  if (r.verified === "already")
    return {
      ok: true,
      summary: `${thing === "it" ? "It" : thing} is already ${action === "pause" ? "paused" : "playing"} on ${name}.`,
    };
  return {
    ok: true,
    summary:
      action === "pause"
        ? `Paused ${thing} on ${name}.`
        : `${thing === "it" ? "It" : thing} is playing on ${name}.`,
  };
}
