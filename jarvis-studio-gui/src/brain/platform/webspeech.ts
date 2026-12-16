/* Web Speech TTS — ANDROID FORK (Milestone 1B).
 *
 * Speaks JARVIS's replies using the WebView's SpeechSynthesis API, which on Android
 * is backed by the device's native TextToSpeech engine. This gives real on-device
 * spoken output with no custom Kotlin plugin. (A dedicated TextToSpeech plugin can
 * replace this later for finer voice control; the interface is the same.)
 *
 * Implements platform/index.ts `TextToSpeech`. `speak()` resolves when the utterance
 * finishes, errors, or a length-based safety timeout fires (so the caller's
 * "speaking" status can never get stuck — e.g. in a headless browser with no voices).
 */

import { invoke } from "@tauri-apps/api/core";
import type { TextToSpeech } from "./index";
import { inTauri } from "../tools/httpClient";
import { stripMarkdownForSpeech } from "../formatting";

function synth(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window
    ? window.speechSynthesis
    : null;
}

/** The voice chosen in Settings, by its exact name; "" lets the engine choose
 *  (the best installed voice for the device language). */
let voiceName = "";
export function setSpeechVoice(name: string): void {
  voiceName = typeof name === "string" ? name : "";
}

export interface InstalledVoice {
  name: string;
  /** BCP-47 tag, e.g. "en-GB". */
  language: string;
  /** Android's Voice.QUALITY_* (higher is better). */
  quality: number;
  /** Needs the network to speak. */
  network: boolean;
}

/** The phone's installed voices, for the Settings picker. The first call starts
 *  the engine, so an empty list with `ready: false` means "ask again shortly". */
export async function listVoices(): Promise<{ ready: boolean; voices: InstalledVoice[] }> {
  if (!inTauri()) {
    const s = synth();
    const voices = s ? s.getVoices() : [];
    return {
      ready: true,
      voices: voices.map((v) => ({
        name: v.name,
        language: v.lang,
        quality: 0,
        network: !v.localService,
      })),
    };
  }
  try {
    const r = (await invoke("plugin:phone|list_voices")) as {
      ready?: boolean;
      voices?: InstalledVoice[];
    };
    return { ready: r?.ready === true, voices: Array.isArray(r?.voices) ? r.voices : [] };
  } catch {
    return { ready: true, voices: [] };
  }
}

// Native Android TextToSpeech (via tauri-plugin-phone). Android System WebView does
// NOT implement window.speechSynthesis, so on-device this is the ONLY way to actually
// produce audio. Returns false if the plugin call fails (then we fall back to synth).
async function nativeSpeak(text: string): Promise<boolean> {
  try {
    await invoke("plugin:phone|speak", { text, voice: voiceName });
    return true;
  } catch {
    return false;
  }
}

// Real completion, polled the same reliable way wake-word detections are (the Tauri
// event/Channel bridge drops callbacks on this device — see wakeword.ts). `estimateMs`
// remains only as a safety-net ceiling in case the native UtteranceProgressListener
// never fires on some OEM TTS engine; it used to be the ONLY signal, which let the
// "speaking" status (and anything gated on it, like the phone-control STOP banner)
// disappear early on longer replies whose real duration ran past the guess.
let stopCurrent: (() => void) | null = null;
/** Bumped by every stop() (and every speak()). A STOP that lands while the native speak
 *  call is still in flight finds no `stopCurrent` to cut short, and the wait that started
 *  after it would never see speech begin: it sat out the whole length ceiling (minutes)
 *  with the turn still busy, so the next request was ignored. */
let generation = 0;
/**
 * Ceiling for how long an utterance could possibly take.
 *
 * This is ONLY a backstop for an OEM engine whose UtteranceProgressListener never
 * fires — `pollNativeSpeaking` is the real completion signal. It was capped at 30s,
 * which is shorter than the actual speech for anything past ~530 characters: the
 * timer fired mid-sentence, resolved speak(), and tore down the poller, so
 * "speaking" went false while Android was still talking — the exact early-drop the
 * polling was added to fix. A 1500-char reply takes ~100s and got cut at 30.
 *
 * 55ms/char is also optimistic (that's ~18 chars/sec; Android's default English
 * voice runs nearer 14), so the rate is relaxed too.
 *
 * The cap was 3 minutes, which 80ms/char reaches at ~2,200 characters. Nothing over the
 * engine's 4000-character limit was spoken then; now a long reply is spoken in pieces
 * (PhonePlugin `speakNow`), and the 3-minute cap let go mid-reply with STOP gone. It
 * only bounds an engine that started and never said it finished, where the estimate is
 * about the reply's real length anyway: 20 minutes is ~15,000 characters.
 */
function estimateMs(text: string): number {
  return Math.min(20 * 60_000, 1500 + text.length * 80);
}
async function pollNativeSpeaking(): Promise<boolean> {
  try {
    const st = (await invoke("plugin:phone|poll_speaking")) as { speaking?: boolean };
    return Boolean(st?.speaking);
  } catch {
    return false;
  }
}
const SPEAK_POLL_MS = 150;
/**
 * How long speech may take to start before the wait gives up on it. Android drops some
 * utterances without ever starting them: text over the engine's input limit (4000
 * chars on most), a voice that can't speak right now, an engine that failed to start.
 * The wait used to sit out the whole length ceiling then (49 s for a 600-char answer,
 * 3 minutes for a long one) with the turn still busy: the reply was on screen, JARVIS
 * still showed Stop, and a typed request was dropped. Generous, for a cold engine and
 * a network voice.
 */
export const SPEECH_START_GRACE_MS = 10_000;
export const NO_START_WARNING =
  "The phone's text-to-speech didn't start talking. Check the phone's text-to-speech settings; replies still show as text.";
let onTrouble: ((message: string) => void) | null = null;
let warnedNoStart = false;
/** Where a speech problem is reported (the HUD's warnings), once per session. */
export function onSpeechTrouble(fn: ((message: string) => void) | null): void {
  onTrouble = fn;
}
/** The wait ended with the engine never having started: say so, once a session. */
function reportNoStart(): void {
  if (warnedNoStart || !onTrouble) return;
  warnedNoStart = true;
  onTrouble(NO_START_WARNING);
}

/** True when the WebView actually has a usable TTS voice. */
export function ttsAvailable(): boolean {
  const s = synth();
  if (!s) return false;
  try {
    return s.getVoices().length > 0;
  } catch {
    return false;
  }
}

/** The voice chosen in Settings; otherwise the browser's own default for the
 *  page's language (by the voice's fields, not its name). */
function pickVoice(s: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = s.getVoices();
  if (!voices.length) return null;
  const chosen = voices.find((v) => v.name === voiceName);
  if (chosen) return chosen;
  const language = (navigator.language || "en").toLowerCase().split("-")[0];
  const same = voices.filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === language);
  const pool = same.length ? same : voices;
  return pool.find((v) => v.default) ?? pool[0];
}

export const webSpeechTTS: TextToSpeech = {
  async speak(text: string): Promise<boolean> {
    // The transcript can contain **bold** and other readable Markdown. Passing
    // it through unchanged makes Android literally say "asterisk asterisk".
    const clean = stripMarkdownForSpeech(text);
    if (!clean) return false;

    // On-device: speak through native Android TextToSpeech (the WebView has no
    // speechSynthesis). Hold "speaking" for an estimated duration, interruptible.
    if (inTauri()) {
      const mine = ++generation;
      const ok = await nativeSpeak(clean);
      if (mine !== generation) {
        // Stopped (or replaced) while the call was in flight: make sure it stays quiet.
        invoke("plugin:phone|stop_speaking").catch(() => {});
        return false;
      }
      if (ok) {
        const played = await new Promise<boolean>((resolve) => {
          let settled = false;
          let sawSpeaking = false;
          const finish = (toEnd: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);
            clearTimeout(startTimer);
            clearInterval(poller);
            stopCurrent = null;
            resolve(toEnd);
          };
          // Ceiling only — real completion (below) resolves first in the normal
          // case. Guards against an OEM engine that never fires onDone/onError.
          // A short reply's ceiling comes before the start grace: it ending with nothing
          // ever spoken is the same never-started case (the 12-16 emulator run).
          const safetyTimer = setTimeout(() => {
            if (!sawSpeaking) reportNoStart();
            finish(sawSpeaking);
          }, estimateMs(clean));
          // Never started: the engine dropped it, or can't talk at all (SPEECH_START_GRACE_MS).
          const startTimer = setTimeout(() => {
            if (sawSpeaking) return;
            reportNoStart();
            finish(false);
          }, SPEECH_START_GRACE_MS);
          // onStart can lag a beat behind the speak() call returning, so only treat
          // "not speaking" as completion once we've actually observed it start —
          // otherwise the very first poll (before onStart fires) would look like
          // an instantly-finished utterance and cut the wait short immediately.
          const poller = setInterval(() => {
            void pollNativeSpeaking().then((isSpeaking) => {
              if (isSpeaking) sawSpeaking = true;
              else if (sawSpeaking) finish(true);
            });
          }, SPEAK_POLL_MS);
          stopCurrent = () => finish(false);
        });
        return played && mine === generation;
      }
      // Native call failed — fall through to the synth path (unlikely on Android).
    }

    // Browser-preview path: the Web Speech synthesis API (works in real browsers).
    const s = synth();
    if (!s) return false;
    const mine = generation;
    const played = await new Promise<boolean>((resolve) => {
      try {
        s.cancel(); // never overlap with a previous utterance
        const u = new SpeechSynthesisUtterance(clean);
        const v = pickVoice(s);
        if (v) u.voice = v;
        u.rate = 1.0;
        u.pitch = 1.0;
        let done = false;
        const finish = (toEnd: boolean) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(toEnd);
        };
        u.onend = () => finish(true);
        u.onerror = () => finish(false);
        // Safety net: if onend never fires (some WebViews/headless), resolve anyway.
        const timer = setTimeout(() => finish(true), Math.min(45000, 2500 + clean.length * 70));
        s.speak(u);
      } catch {
        resolve(false);
      }
    });
    return played && mine === generation;
  },

  stop(): Promise<void> {
    generation++;
    if (inTauri()) invoke("plugin:phone|stop_speaking").catch(() => {});
    if (stopCurrent) stopCurrent(); // cut the native "speaking" wait short
    try {
      synth()?.cancel();
    } catch {
      /* ignore */
    }
    return Promise.resolve();
  },
};
