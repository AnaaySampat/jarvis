/* Wake word ("Hey Jarvis") — ANDROID FORK.
 *
 * openWakeWord listens on-device (free, instant, always running). On a detection the
 * native engine keeps recording until the command ends and hands over ONE clip — the
 * seconds before the wake plus the command (CommandCapture in WakePreRoll.kt). It is
 * transcribed once; the command counts only if the recogniser also heard "Hey Jarvis" in
 * it, and is whatever follows that. The mic is never handed over, so "Hey Jarvis, open X"
 * in one breath keeps its first words (the old WebView-mic handoff lost ~0.5–1 s).
 *
 * The old Whisper-in-a-loop hack (record 3.5s → API → regex → repeat) is gone.
 */

import { noteVoice } from "./voiceLevel";
import { invoke } from "@tauri-apps/api/core";
import { transcribe, isNoiseTranscript, sttErrorText } from "./stt";
import { inTauri, isOffline } from "../tools/httpClient";
import { base64ToBytes } from "../tools/base64";

const WAKE =
  /\b(?:hey\s+|ok(?:ay)?\s+|hi\s+)?j[ae][rv]+i[s5]\b|(?:(?:हे|है|हाय|हेलो|ओके)\s*)?(?:जार्विस|जारविस|जार्वेस)/i;

/** "Hey Jarvis" the way a recogniser writes it: a greeting, then the name. Whisper also
 *  spells the name Jervis, Javis or Travis, and hears "Hey" as "Kay" or "A." (live
 *  2026-09-27). A bare "Jarvis" doesn't count — "my Jarvis app" is someone talking ABOUT
 *  JARVIS, which is how the 2026-09-26 false wake started. */
const WAKE_PHRASE =
  /(?:\b(?:hey|hi|hay|hei|ay|eh|kay|ok(?:ay)?|hello|yo)\b[\s,.!-]*|\ba[.,!]\s*)(?:j|ch|tr)[ae]r?v[aeiu]s\b|(?:हे|है|हाय|हेलो|ओके)[\s,.!-]*(?:जार्विस|जारविस|जार्वेस)/i;

export function heardWakePhrase(text: string): boolean {
  return WAKE_PHRASE.test(text);
}

// How long to wait for the clip: the native capture's 15 s ceiling plus slack.
const CLIP_WAIT_MS = 19000;
const POLL_MS = 140; // how often JS asks the native engine "any new detection?" — low
// enough that a wake is picked up almost immediately (the poll is a cheap atomic read).
const POLL_STUCK_MS = 3000; // a poll unanswered this long is presumed dropped
// After the microphone permission was refused: how often to look (without asking) whether
// it has been granted since, in the dialog or in Android's settings.
const MIC_RECHECK_MS = 2000;
/** What a wake heard while offline says, once per offline spell. */
export const WAKE_OFFLINE =
  "You're offline, so I can't understand commands right now. I'll listen again once you're back online.";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const DEFAULT_WAKE_SENSITIVITY = 60;

export function normalizeWakeSensitivity(level: unknown): number {
  return typeof level === "number" && Number.isFinite(level)
    ? Math.max(0, Math.min(100, Math.round(level)))
    : DEFAULT_WAKE_SENSITIVITY;
}

/** Native preferences apply to the running listener and survive service/app restarts. */
export async function setWakeSensitivity(level: number): Promise<void> {
  if (!inTauri()) return;
  const response = await invoke<{ ok: boolean; summary: string }>(
    "plugin:phone|set_wake_sensitivity",
    { level: normalizeWakeSensitivity(level) },
  );
  if (response?.ok !== true) {
    throw new Error(response?.summary || "Could not save wake word sensitivity.");
  }
}

function stripWake(text: string): string {
  return text
    .replace(WAKE, "")
    .replace(/^[\s,.:;!?-]+/, "")
    .trim();
}

/** The command in a clip's transcript: what follows its LAST "Hey Jarvis" (the pre-roll
 *  can hold talk from before it). null when no wake phrase was heard — a false wake. */
export function commandAfterWake(text: string): string | null {
  let end = -1;
  for (const m of text.matchAll(new RegExp(WAKE_PHRASE.source, "gi"))) end = m.index + m[0].length;
  return end < 0 ? null : stripWake(text.slice(end));
}

const LEADING_WAKE = new RegExp(`^\\s*(?:(?:${WAKE_PHRASE.source})[\\s,.!?-]*)+`, "i");

/** What was said to a mic a wake opened, without "Hey Jarvis" said again at its start ("" when
 *  that was all of it). Only at the start: "text Papa hey Jarvis works" keeps its words. */
export function withoutRepeatedWake(text: string): string {
  return text.replace(LEADING_WAKE, "").trim();
}

export interface WakeWordOpts {
  groqKey?: string;
  vertexSaJson?: string; // not used to transcribe (that's in `transcribe`) — only to
  // compute the config signature so syncWakeWord() knows when to restart the engine.
  /** `wake: true`: a "Hey Jarvis" clip, transcribed with the wake prompt (stt.ts). */
  transcribe?: (blob: Blob, o?: { wake?: boolean }) => Promise<string>;
  isBusy: () => boolean;
  /** A wake heard while isBusy(): true once JARVIS is free to take it (a reply being read
   *  out was cut short), false to drop it, having told the user why. Never queues. */
  onBusy?: () => Promise<boolean>;
  onStatus?: (s: "listening" | "idle") => void;
  /** The command, and when it was heard: the clip arrived (the native capture heard it
   *  end) and its transcript came back. For the turn timings, and it marks the request as
   *  said aloud. */
  onCommand: (text: string, heard: { heardAt: number; transcribedAt: number }) => void;
  onError?: (msg: string) => void;
  onFatal?: (msg: string) => void;
  /** Android refused the microphone: told once; the engine stops asking until it's granted. */
  onMicDenied?: () => void;
  /** "Hey Jarvis" came with no command and the engine can't go on recording for it: the
   *  caller opens its own mic instead. */
  onWakeOnly?: () => void;
  /** JARVIS listened on for the command, and none came. */
  onNotHeard?: () => void;
}

// ── Stuck-listener recovery ───────────────────────────────────────────────────
// Reported live: "after a timer is set, JARVIS stopped responding to Hey Jarvis."
// The obvious mechanism — the Clock intent stealing foreground and the mic
// foreground-service resume being refused — was MEASURED AND RULED OUT:
// EXTRA_SKIP_UI keeps JARVIS as topResumedActivity and polling never pauses.
// The real trigger is still unidentified.
//
// What IS certain from the code is that this listener had two ways to wedge
// permanently, both of which present exactly as "the wake word just stopped":
//   1. `handling` was set before an unbounded await (then getUserMedia; the mic is
//      no longer handed over, but a dropped poll reply would do the same): the
//      finally never runs, `handling` stays true and poll() early-returns forever.
//   2. a failed resume was swallowed by an empty catch, so nothing recovered and
//      nothing was reported.
// So rather than guess at the trigger, bound every wait and supervise the state:
// whatever wedges it, it un-wedges itself within HANDLING_MAX_MS and says so.
/** How often "Hey Jarvis" said again, and nothing else, keeps JARVIS listening for a command. */
const LISTEN_ON_TRIES = 3;
const HANDLING_MAX_MS = 45000; // ceiling on one wake→command→resume cycle

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** A detection's clip: base64 WAV of the wake plus the command, and whether anything past
 *  the wake word sounded like speech. */
interface Clip {
  wav: string;
  speech: boolean;
}

export class WakeWordListener {
  private on = false;
  private handling = false;
  private handlingSince = 0;
  /** The command being recorded was cancelled: its clip is thrown away when it comes. */
  private dropped = false;
  private bootTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;
  private lastSeq = -1; // baseline set on first poll so we ignore prior detections
  private notListeningStreak = 0;
  private onVisible?: () => void;
  /** When the in-flight poll started (0 = none). See poll(). */
  private pollingSince = 0;
  /** The microphone permission was refused: don't ask again (each start_wake_word re-raises
   *  Android's prompt) until a check says it's granted. */
  private micDenied = false;
  private micCheckedAt = 0;
  /** A wake was dropped as offline and the user told; reset once a wake finds us online. */
  private offlineSaid = false;

  constructor(private opts: WakeWordOpts) {}

  get active(): boolean {
    return this.on;
  }

  /** The user cancelled while the command was being recorded. Native can't be cut short: it
   *  records to the end of the sentence, and nothing is transcribed or sent. */
  cancelCommand(): void {
    if (!this.handling || this.dropped) return;
    this.dropped = true;
    this.show(false);
  }

  /** "Listening" on the screen, from the wake until there is a command or there won't be
   *  one. It stays through writing the clip out: the engine hears what is said meanwhile, and
   *  most of all when the clip was only "Hey Jarvis" again. Going idle for that second looked
   *  like JARVIS stopped listening and started over (2026-12-23). */
  private show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.opts.onStatus?.(on ? "listening" : "idle");
  }
  private shown = false;

  start(): void {
    if (this.on || !inTauri()) return;
    this.on = true;
    // Defer the native work briefly. The syncWakeWord() singleton already guarantees
    // one instance across re-renders; this second guard covers the remaining case of
    // a rapid CONFIG change (e.g. a key being edited) that stops this listener and
    // starts a new one within a few hundred ms — the delay lets stop() cancel this
    // boot before it issues native invokes.
    this.bootTimer = setTimeout(() => {
      this.bootTimer = undefined;
      if (this.on) this.boot();
    }, 150);
  }

  stop(): void {
    this.on = false;
    this.handling = false;
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = undefined;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    if (this.onVisible && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisible);
      this.onVisible = undefined;
    }
    this.shown = false;
    this.opts.onStatus?.("idle");
    void invoke("plugin:phone|stop_wake_word").catch(() => {});
  }

  /**
   * Start the native engine and then POLL it for detections — deliberately NOT the
   * Tauri event/Channel bridge (addPluginListener + trigger). Confirmed live on this
   * device: that bridge drops callbacks during the WebView's startup reloads ("[TAURI]
   * Couldn't find callback id …"), so `register_listener` never completed and native
   * `trigger("wake-detected")` never reached the page — the engine detected "Hey
   * Jarvis" perfectly (score ~0.9) but nothing happened in the app. The plain
   * request/response invoke path, by contrast, is reliable (getDeviceStats polls it
   * every second without loss). So we poll a monotonic detection counter instead.
   */
  private boot(): void {
    // Kick the engine (best-effort — its reply may be dropped by the bridge; the poll
    // loop below confirms liveness and restarts it if it's ever down).
    this.kick();
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);

    // Coming back to the foreground is the moment a resume is most likely to be
    // both needed and permitted (Android refuses a microphone foreground-service
    // start from the background). Cheap insurance for every app-switch path —
    // phone_task, the calendar's ACTION_INSERT fallback, the user leaving the app.
    if (typeof document !== "undefined") {
      this.onVisible = () => {
        if (!this.on || this.handling || document.hidden) return;
        // Back from Android's settings, perhaps with the mic now allowed: look, don't ask.
        if (this.micDenied) void this.recheckMic(true);
        else this.kick();
      };
      document.addEventListener("visibilitychange", this.onVisible);
    }
  }

  /**
   * One poll in flight at a time. A detection's audio rides on exactly one reply, and
   * that ~130 KB reply is slow: with overlapping polls the next, tiny reply overtook it
   * and reported the wake with no audio (live 2026-09-27, 114 ms apart), so it went
   * through unchecked. Bounded, so a reply the bridge drops can't stop polling for good.
   */
  private async poll(): Promise<void> {
    if (Date.now() - this.pollingSince < POLL_STUCK_MS) return;
    this.pollingSince = Date.now();
    try {
      await this.pollOnce();
    } finally {
      this.pollingSince = 0;
    }
  }

  private async pollOnce(): Promise<void> {
    // Skip while onWake() is handling a command — it polls for the clip itself. But never trust
    // that flag indefinitely: if it has been set longer than a whole cycle could
    // possibly take, something wedged and this is the only code left running that
    // can notice (see the stuck-listener note above).
    if (this.handling) {
      if (Date.now() - this.handlingSince < HANDLING_MAX_MS) return;
      this.handling = false;
      this.show(false);
      this.opts.onError?.("Wake word got stuck mid-command — restarting the listener.");
      this.kick();
      return;
    }
    type WakeState = { seq?: number; listening?: boolean; preRoll?: string; speech?: boolean };
    let st: WakeState | null = null;
    try {
      st = (await invoke("plugin:phone|poll_wake_word")) as WakeState;
    } catch {
      return; // transient bridge hiccup — just try again next tick
    }
    if (!st || !this.on) return;
    const seq = typeof st.seq === "number" ? st.seq : 0;
    if (this.lastSeq < 0) {
      this.lastSeq = seq; // first poll: baseline, don't react to pre-existing detections
    } else if (seq > this.lastSeq) {
      this.lastSeq = seq;
      void this.onWake(st.preRoll ? { wav: st.preRoll, speech: st.speech !== false } : undefined);
      return;
    }
    if (st.listening) {
      this.notListeningStreak = 0;
      this.micDenied = false;
    } else if (this.micDenied) {
      // Already said; asking again would only raise the prompt again.
      await this.recheckMic();
    } else {
      // Engine isn't up — (re)start it. On a fresh cold start the first attempts may
      // race the bridge; only surface a fatal if it stays down for a sustained stretch
      // (~6s), which points at a genuine mic/asset failure rather than a startup blip.
      this.notListeningStreak += 1;
      this.kick();
      if (this.notListeningStreak === 20) {
        this.opts.onFatal?.(
          "Could not start on-device wake word — check that JARVIS has microphone access.",
        );
      }
    }
  }

  /**
   * Start (or revive) the native engine. Without the microphone permission native shows
   * Android's prompt and answers "Microphone permission required"; the poll loop used to
   * ask again every 140 ms, raising the prompt over and over. After one refusal it stops
   * asking, says so once (onMicDenied) and only looks whether it's been granted since.
   */
  private kick(): void {
    if (this.micDenied) return;
    void invoke("plugin:phone|start_wake_word").then(
      (r) => {
        const res = r as { ok?: boolean; summary?: string } | null;
        if (!this.on || this.micDenied || res?.ok !== false) return;
        if (!/permission/i.test(res.summary ?? "")) return;
        this.micDenied = true;
        this.micCheckedAt = Date.now();
        this.opts.onMicDenied?.();
      },
      () => {},
    );
  }

  /** While refused: every MIC_RECHECK_MS (or now), read the permission without asking for
   *  it (health_status), and start the engine once it's granted. */
  private async recheckMic(now = false): Promise<void> {
    if (!now && Date.now() - this.micCheckedAt < MIC_RECHECK_MS) return;
    this.micCheckedAt = Date.now();
    try {
      const h = (await withTimeout(
        invoke("plugin:phone|health_status"),
        POLL_STUCK_MS,
        "health status",
      )) as { permissions?: { microphone?: boolean } } | null;
      if (h?.permissions?.microphone !== true || !this.on) return;
    } catch {
      return;
    }
    this.micDenied = false;
    this.notListeningStreak = 0;
    this.kick();
  }

  private async onWake(clip?: Clip): Promise<void> {
    if (!this.on || this.handling) return;
    this.handling = true;
    this.handlingSince = Date.now();
    this.dropped = false;
    try {
      // Native has already beeped and buzzed, so a wake heard while JARVIS is busy can't
      // just be dropped: that reads as "it heard me and ignored me" (2026-12-04). onBusy
      // says why, or makes room by cutting a spoken reply short.
      if (this.opts.isBusy() && !(await this.opts.onBusy?.())) return;
      if (!this.on) return;
      // Light the HUD "listening" state the INSTANT we pick up the wake — the command is
      // still being recorded natively, and silence here would feel dead.
      this.show(true);
      const c = clip ?? (await this.fetchClip());
      if (this.dropped) return;
      const heardAt = Date.now();
      // No clip (a lost reply): nothing to go on.
      if (!c || !this.on) return;
      // Offline, the recogniser can't be reached: say so once per spell, not per wake.
      if (isOffline()) {
        if (!this.offlineSaid) this.opts.onError?.(WAKE_OFFLINE);
        this.offlineSaid = true;
        return;
      }
      this.offlineSaid = false;
      // "Hey Jarvis" and a pause: nothing said after the wake, so nothing to transcribe
      // (the recogniser would only invent a phantom command). Native has already cued
      // and buzzed: listen on for the command rather than drop it.
      if (!c.speech) {
        await this.listenOn();
        return;
      }

      let text = "";
      try {
        const wav = new Blob([base64ToBytes(c.wav)], { type: "audio/wav" });
        // The wake prompt starts at the name, never the command prompt's "Hey JARVIS":
        // Whisper can echo its prompt, and an echo with no greeting can't pass the wake
        // check on its own.
        text = await this.transcribeBlob(wav, { wake: true });
      } catch (e) {
        if (!this.dropped) this.opts.onError?.(sttErrorText(e));
        return;
      }
      if (this.dropped) return;

      // The on-device model also fires on conversation that only sounds close (live
      // 2026-09-26), and its scores can't tell them apart: genuine wakes on this phone
      // scored as low as 0.37. So a command counts only if "Hey Jarvis" is in the clip.
      const clean = commandAfterWake(text);
      if (clean === null) {
        console.info(`[wake] ignored — no "Hey Jarvis" in the clip: "${text.slice(0, 60)}"`);
        return;
      }
      // Drop Whisper's stock silence hallucinations ("thank you", "thanks for watching", …)
      // so a wake with no real command doesn't fire a phantom turn. "Hey Jarvis" with
      // nothing after it was a real wake: listen on for the command (as above).
      if (!this.on) return;
      if (!clean || isNoiseTranscript(clean)) {
        await this.listenOn();
        return;
      }
      this.show(false);
      this.opts.onCommand(clean, { heardAt, transcribedAt: Date.now() });
      await this.settle();
    } finally {
      this.show(false);
      this.handling = false;
      // The engine keeps running through a command; this only revives one that died.
      if (this.on) {
        try {
          await invoke("plugin:phone|start_wake_word");
        } catch (e) {
          // Never silent. A resume can legitimately be refused while the app is
          // backgrounded (Android blocks starting a microphone foreground service
          // from there) — that case is expected and the visibilitychange handler
          // above will retry, so only bother the user when we ARE visible and it
          // still failed, which means the engine is genuinely down.
          const hidden = typeof document !== "undefined" && document.hidden;
          if (!hidden) {
            this.opts.onError?.(
              `Couldn't restart wake-word listening: ${String((e as Error)?.message ?? e)}`,
            );
          }
        }
      }
    }
  }

  /** The wake came with no command: the engine goes on recording, on the same microphone, and
   *  its next clip is the command. The WebView's mic used to open instead: it took 2 s, and a
   *  second "Hey Jarvis" in that gap was heard by the engine and thrown away as busy (live
   *  2026-12-23). "Hey Jarvis" said again is not the command: listen on for it. */
  private async listenOn(): Promise<void> {
    for (let i = 0; i < LISTEN_ON_TRIES; i += 1) {
      this.handlingSince = Date.now(); // each round is bounded by itself
      const r = await withTimeout(
        invoke("plugin:phone|wake_listen_on"),
        POLL_STUCK_MS,
        "listen on",
      ).catch(() => null);
      if (!this.on || this.dropped) return;
      if ((r as { ok?: boolean } | null)?.ok !== true) {
        this.show(false);
        this.opts.onWakeOnly?.();
        return;
      }
      this.show(true);
      const c = await this.fetchClip();
      if (this.dropped) return;
      const heardAt = Date.now();
      if (!this.on) return;
      if (!c?.speech) break;
      let text = "";
      try {
        const wav = new Blob([base64ToBytes(c.wav)], { type: "audio/wav" });
        text = await this.transcribeBlob(wav);
      } catch (e) {
        if (!this.dropped) this.opts.onError?.(sttErrorText(e));
        return;
      }
      if (!this.on || this.dropped) return;
      const clean = withoutRepeatedWake(text);
      if (text.trim() && !clean) continue;
      if (isNoiseTranscript(clean)) break;
      this.show(false);
      this.opts.onCommand(clean, { heardAt, transcribedAt: Date.now() });
      await this.settle();
      return;
    }
    this.show(false);
    this.opts.onNotHeard?.();
  }

  private transcribeBlob(blob: Blob, o?: { wake?: boolean }): Promise<string> {
    if (this.opts.transcribe) return this.opts.transcribe(blob, o);
    const key = (this.opts.groqKey || "").trim();
    if (!key) {
      return Promise.reject(
        new Error("Add a Groq API key to transcribe commands after “Hey Jarvis”."),
      );
    }
    return transcribe(blob, { groqKey: key, ...o });
  }

  /** The clip, which the engine hands over once the command has ended. */
  private async fetchClip(): Promise<Clip | undefined> {
    const until = Date.now() + CLIP_WAIT_MS;
    while (this.on && Date.now() < until) {
      try {
        // Bounded: the bridge can drop a reply, and an unanswered await would wedge us.
        const st = (await withTimeout(
          invoke("plugin:phone|poll_wake_word"),
          POLL_STUCK_MS,
          "wake poll",
        )) as {
          seq?: number;
          preRoll?: string;
          speech?: boolean;
          rms?: number;
          room?: number;
        } | null;
        if (st?.rms != null && st.room != null) noteVoice(st.rms, st.room);
        // "Hey Jarvis" again while the last one was being handled: this clip is that one's.
        if (typeof st?.seq === "number") this.lastSeq = Math.max(this.lastSeq, st.seq);
        if (st?.preRoll) return { wav: st.preRoll, speech: st.speech !== false };
      } catch {
        // try again
      }
      await sleep(POLL_MS);
    }
    console.warn("[wake] the command clip never arrived");
    return undefined;
  }

  private async settle(): Promise<void> {
    for (let i = 0; i < 12 && this.on && !this.opts.isBusy(); i += 1) {
      await sleep(100);
    }
  }
}

// ── App-global singleton ──────────────────────────────────────────────────────
// The wake engine is a single, app-lived resource backed by an Android foreground
// service — it's meant to OUTLIVE the React component tree, not be spun up and torn
// down on every effect run. Tying its lifecycle to a useEffect's mount/cleanup was
// the actual root-cause bug: React StrictMode (main.jsx) and rapid startup
// re-renders mount → unmount → remount the effect, so a transient listener's async
// native boot got torn down mid-flight, orphaning Tauri IPC callbacks ("[TAURI]
// Couldn't find callback id …") and hanging boot() before start_wake_word ever
// dispatched. This manager dedupes by config signature so EXACTLY ONE engine boots
// no matter how many times the effect re-runs, and it only stops when the caller
// explicitly asks (wake word turned off, or every credential removed).
let current: WakeWordListener | null = null;
let currentSig: string | null = null;

/** Cheap, non-secret signature of the config that would change the engine. */
function sigOf(opts: WakeWordOpts): string {
  const s = `${opts.groqKey || ""} ${opts.vertexSaJson || ""}`;
  let h = 5381;
  for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

/**
 * Idempotently reconcile the wake engine to the desired state. Pass `null` to turn
 * it off. SAFE TO CALL ON EVERY RENDER: re-invoking with the same config is a no-op,
 * so it doesn't matter how many times (or how erratically) a React effect fires it.
 * Do NOT wire this to an effect's cleanup — let it own the lifecycle across renders.
 */
export function syncWakeWord(opts: WakeWordOpts | null): void {
  if (!inTauri()) return;
  if (!opts || (!(opts.groqKey || "").trim() && !(opts.vertexSaJson || "").trim())) {
    if (current) {
      current.stop();
      current = null;
      currentSig = null;
    }
    return;
  }
  const sig = sigOf(opts);
  if (current && currentSig === sig) return; // already running with this exact config
  current?.stop();
  current = new WakeWordListener(opts);
  currentSig = sig;
  current.start();
}

/** Drops the command "Hey Jarvis" is recording now, if any. */
export function cancelWakeCommand(): void {
  current?.cancelCommand();
}
