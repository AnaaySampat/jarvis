/**
 * Google Cast on the native bridge (docs/ARCHITECTURE.md §6a ▸ Cast): CastClient.kt and
 * CastDiscovery.kt behind `plugin:phone|cast_discover`, `cast_play`, `cast_status`,
 * `cast_stop` and `cast_media`. Each call has its own ceiling, longer than the native
 * one (a play launches the receiver, loads the link and waits for it to report playing).
 *
 * What a Cast device says (its name, its app, a title) is the device's text, not the
 * user's: every string is capped and kept as data.
 */

import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../tools/httpClient";

export interface CastDevice {
  /** The device's own id (mDNS TXT `id`): stays the same when its address changes. */
  id: string;
  /** The name the user gave it ("Living Room TV"). */
  name: string;
  model: string;
  host: string;
  port: number;
}

export interface CastTarget {
  host: string;
  port: number;
}

export interface CastPlayArgs {
  /** `media` (Default Media Receiver) or `youtube`. */
  receiver: string;
  url: string;
  contentType: string;
  videoId: string;
  title: string;
  startS: number;
  /** video / audio / image, for the Default Media Receiver. */
  kind: string;
}

export interface CastReply {
  ok: boolean;
  summary: string;
  error?: string;
  /** How a success was read back: playing, app_running, stopped, nothing_casting,
   *  already, read_back. */
  verified?: string;
  playerState?: string;
  title?: string;
  /** The app on the device now ("" when nothing is cast). */
  app?: string;
  appId?: string;
  contentId?: string;
  volume?: number;
  muted?: boolean;
}

const DISCOVER_EXTRA_MS = 20_000;
const PLAY_TIMEOUT_MS = 45_000;
const CONTROL_TIMEOUT_MS = 20_000;

/** A device's text made safe to show: no control or line-separator characters, capped. */
const text = (v: unknown, max = 200) =>
  [...String(v ?? "")]
    .filter((c) => {
      const n = c.codePointAt(0) ?? 0;
      return n >= 0x20 && n !== 0x7f && n !== 0x2028 && n !== 0x2029;
    })
    .join("")
    .slice(0, max);

async function call<T>(cmd: string, args: Record<string, unknown>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      invoke<T>(`plugin:phone|${cmd}`, args),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The Cast device didn't respond.")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function reply(r: Partial<Record<keyof CastReply, unknown>> | null | undefined): CastReply {
  const out: CastReply = { ok: r?.ok === true, summary: text(r?.summary, 400) };
  if (r?.error) out.error = text(r.error, 40);
  if (r?.verified) out.verified = text(r.verified, 40);
  if (r?.playerState) out.playerState = text(r.playerState, 20);
  if (r?.title) out.title = text(r.title, 120);
  if (r && "app" in r) out.app = text(r.app, 60);
  if (r?.appId) out.appId = text(r.appId, 20);
  if (r?.contentId) out.contentId = text(r.contentId, 2048);
  if (typeof r?.volume === "number") out.volume = r.volume;
  if (typeof r?.muted === "boolean") out.muted = r.muted;
  return out;
}

const offDevice = (): CastReply => ({
  ok: false,
  summary: "Casting only works on the phone.",
  error: "not_on_device",
});

async function guarded(cmd: string, args: Record<string, unknown>, ms: number): Promise<CastReply> {
  if (!inTauri()) return offDevice();
  try {
    return reply(await call<Record<string, unknown>>(cmd, args, ms));
  } catch (err) {
    return {
      ok: false,
      summary: err instanceof Error ? err.message : String(err),
      error: "unreachable",
    };
  }
}

/** Cast devices on the home Wi-Fi, after a scan of about `timeoutMs`. */
export async function castDiscover(
  timeoutMs = 4_000,
): Promise<{ ok: boolean; devices: CastDevice[]; summary: string }> {
  if (!inTauri())
    return { ok: false, devices: [], summary: "Finding Cast devices only works on the phone." };
  try {
    const r = await call<{ ok?: boolean; devices?: unknown; summary?: string }>(
      "cast_discover",
      { timeoutMs },
      timeoutMs + DISCOVER_EXTRA_MS,
    );
    const list = Array.isArray(r?.devices) ? (r.devices as Record<string, unknown>[]) : [];
    const devices = list
      .map((d) => ({
        id: text(d?.id, 64),
        name: text(d?.name, 60),
        model: text(d?.model, 60),
        host: text(d?.host, 64),
        port: Number(d?.port) || 8009,
      }))
      .filter((d) => d.id && d.host);
    return { ok: r?.ok === true, devices, summary: text(r?.summary, 300) };
  } catch (err) {
    return {
      ok: false,
      devices: [],
      summary: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Play a link; `ok` only once the device reported it playing (see `verified`). */
export function castPlay(target: CastTarget, play: CastPlayArgs): Promise<CastReply> {
  return guarded(
    "cast_play",
    {
      host: target.host,
      port: target.port,
      receiver: play.receiver,
      url: play.url,
      contentType: play.contentType,
      videoId: play.videoId,
      title: play.title,
      startS: Math.max(0, Math.floor(play.startS || 0)),
      kind: play.kind,
    },
    PLAY_TIMEOUT_MS,
  );
}

/** What the device is playing now. */
export function castStatus(target: CastTarget): Promise<CastReply> {
  return guarded("cast_status", { host: target.host, port: target.port }, CONTROL_TIMEOUT_MS);
}

/** Stop casting (the app closes; read back from the receiver). */
export function castStop(target: CastTarget): Promise<CastReply> {
  return guarded("cast_stop", { host: target.host, port: target.port }, CONTROL_TIMEOUT_MS);
}

/** Pause or resume, read back from the media status. */
export function castMedia(target: CastTarget, action: "pause" | "play"): Promise<CastReply> {
  return guarded(
    "cast_media",
    { host: target.host, port: target.port, action },
    CONTROL_TIMEOUT_MS,
  );
}
