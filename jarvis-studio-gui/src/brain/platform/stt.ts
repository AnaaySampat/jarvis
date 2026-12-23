/* Speech-to-text — ANDROID FORK.
 *
 * Captures microphone audio in the WebView via MediaRecorder, then transcribes it
 * with Groq's Whisper Large v3 Turbo endpoint. Requires a Groq API key (free tier).
 */

import { platformFetch, withRetry } from "../tools/httpClient";
import { bytesToBase64 } from "../tools/base64";
import { splitKeys } from "../resolveConfig";
import { noteVoice } from "./voiceLevel";

const GROQ_STT_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
// Full v3, not turbo: Groq lists 10.3% vs 12% WER, and both return a few-second
// command in well under a second, so the accuracy is nearly free.
const WHISPER_MODEL = "whisper-large-v3";
// Biases spelling/vocabulary toward assistant commands. Whisper can echo its prompt
// on near-silence, so isNoiseTranscript() screens an exact echo.
const WHISPER_PROMPT = "Hey JARVIS, a voice command for a phone assistant.";
// Hinglish in Roman letters: with no language set, Whisper writes in the prompt's script,
// so "torch on karo aur volume kam karo" stays the words the core reads ("karo", and
// "aur"/"phir" joining a chain), not Devanagari or an English translation. Not itself a command: an
// echo is screened as noise, and a real request must never be.
const HINGLISH_PROMPT = "Hey JARVIS, yeh phone assistant ke liye ek voice command hai.";

/**
 * Settings ▸ Voice ▸ Languages I speak (MASTERPLAN quick win 11). `en`, the default, is
 * how it always was: English forced on both recognisers, which turns other speech into
 * an English guess. `en-hi`: English and Hindi mixed, written in Roman letters. `auto`:
 * any language, detected. Kept here with the transcript screens, not in the Rust core:
 * it is what the recogniser is told, before anything reaches the brain.
 */
export type SpeechLanguages = "en" | "en-hi" | "auto";
export const SPEECH_LANGUAGES: SpeechLanguages[] = ["en", "en-hi", "auto"];

/** What each recogniser is told for a setting: Whisper's `language` (none: it detects),
 *  its prompt for a command and for a "Hey Jarvis" clip, and Chirp's language codes. The
 *  wake prompt never says "Hey": an echo of it must fail the wake check (wakeword.ts). */
export function speechOptions(languages: string | undefined): {
  whisperLanguage: string | null;
  prompt: string;
  wakePrompt: string;
  chirpLanguages: string[];
} {
  if (languages === "en-hi")
    return {
      whisperLanguage: null,
      prompt: HINGLISH_PROMPT,
      wakePrompt: "Jarvis, ek voice command hai.",
      chirpLanguages: ["en-IN"],
    };
  const auto = languages === "auto";
  return {
    whisperLanguage: auto ? null : "en",
    prompt: WHISPER_PROMPT,
    wakePrompt: "Jarvis",
    chirpLanguages: [auto ? "auto" : "en-US"],
  };
}

/** The first recording container the WebView supports (Whisper accepts all). */
function pickRecordMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  for (const m of [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/3gpp",
  ]) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

const TICK_MS = 100;
/** The room, for the orb: the quietest of the last few seconds, between two words. */
const ROOM_TICKS = 40;
const SILENT_TICKS = 14; // 1.4 s of quiet after speech
// Speech again after this much quiet (400 ms) means the speaker went on to another part
// ("turn on the torch … and set an alarm"), and from then on it takes LONG_SILENT_TICKS
// (2 s) of quiet to end: a 1.2 s pause between parts plus a word's fade reached the old
// 1.4 s and sent half a chain (2026-12-04 audit). The wake capture does the same
// (CommandCapture in WakePreRoll.kt).
const RESUME_GAP_TICKS = 4;
const LONG_SILENT_TICKS = 20;
const NO_SPEECH_TICKS = 80; // 8 s with nothing that stands out

/** How a recording ended. */
export interface SpeechEnd {
  /** Something stood out from the room. False: it ended with nothing said. */
  heard: boolean;
  /** The quiet it waited for (the per-request timings): 1.4 s, 2 s after a resume, or
   *  the no-speech limit. */
  silenceMs: number;
}

/**
 * Has the speaker finished? null while they may still be talking. `levels` is the RMS of
 * each tick since the mic opened. The room level is re-judged over the whole recording
 * every time, so a command that starts the instant the mic opens still counts once the
 * room behind it has been heard. `noSpeechTicks`: how long to wait when nothing is said.
 * ponytail: plain energy VAD (the wake engine has its own, WakePreRoll.kt) — swap for a
 * model VAD (Silero) if loud rooms keep it from ending; tapping the mic always works.
 */
export function speechEnd(levels: number[], noSpeechTicks = NO_SPEECH_TICKS): SpeechEnd | null {
  const live = levels.filter((v) => v > 0); // exact zeros: mic or analyser still opening
  if (live.length < SILENT_TICKS) return null;
  const room = [...live].sort((a, b) => a - b)[Math.floor(live.length / 10)];
  const loud = Math.max(0.01, room * 2);
  let last = -1; // the last tick of the last run of 2+ loud ones (a lone one is a blip)
  let run = 0;
  let quietest = Infinity;
  let resumed = false;
  levels.forEach((level, i) => {
    // Loud must also be a rise: the WebView's noise suppressor takes ~2 s to settle on a
    // noisy room, and that only ever falls (measured in Chromium, 0.015 → 0.004).
    run = level > loud && level > quietest * 1.5 ? run + 1 : 0;
    if (run >= 2) {
      // i - run - last: the quiet ticks between the last speech and this run's first tick.
      if (last >= 0 && i - run - last >= RESUME_GAP_TICKS) resumed = true;
      last = i;
    }
    if (level > 0) quietest = Math.min(quietest, level);
  });
  if (last < 0) {
    return live.length >= noSpeechTicks
      ? { heard: false, silenceMs: noSpeechTicks * TICK_MS }
      : null;
  }
  const silent = resumed ? LONG_SILENT_TICKS : SILENT_TICKS;
  return levels.length - 1 - last >= silent ? { heard: true, silenceMs: silent * TICK_MS } : null;
}

/** Records a single push-to-talk turn from the microphone. */
export class MicRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  /** The segment before the current one (`rotate`), still recording into its own chunks. */
  private older: { recorder: MediaRecorder; chunks: Blob[] } | null = null;

  get recording(): boolean {
    return this.recorder?.state === "recording";
  }

  /** Begin capturing. Throws if mic permission is denied / unavailable. */
  async start(): Promise<void> {
    if (this.recording) return;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.begin();
  }

  /** A recorder on the open stream, collecting into chunks of its own. */
  private begin(): void {
    const stream = this.stream;
    if (!stream) return;
    const chunks: Blob[] = [];
    const mime = pickRecordMime();
    const recorder = mime
      ? new MediaRecorder(stream, { mimeType: mime })
      : new MediaRecorder(stream);
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    recorder.start(250);
    this.recorder = recorder;
    this.chunks = chunks;
  }

  /** Barge-in (bargeIn.ts) records a whole reply's length while waiting for the user, but
   *  only the last few seconds may go with their words. Start a new segment on the same
   *  mic and keep the current one running beside it, dropping the one before that: at most
   *  two run at once. A container can't be cut mid-stream, so segments are whole files. */
  rotate(): void {
    if (!this.recording || !this.recorder) return;
    this.dropOlder();
    this.older = { recorder: this.recorder, chunks: this.chunks };
    this.begin();
  }

  /** Keep the older segment, which started before the newer one: what the user said just
   *  before now is in it. Without one (no rotation yet), the one running is kept. */
  keepOlder(): void {
    const older = this.older;
    if (!older) return;
    this.older = null;
    try {
      this.recorder?.stop();
    } catch {
      /* dropped either way */
    }
    this.recorder = older.recorder;
    this.chunks = older.chunks;
  }

  private dropOlder(): void {
    const older = this.older;
    this.older = null;
    try {
      if (older && older.recorder.state !== "inactive") older.recorder.stop();
    } catch {
      /* dropped either way */
    }
  }

  /** Hands `fn` the mic's level every 100 ms (RMS over ~85 ms), all of them so far after
   *  `history`, until `fn` returns true or the recording ends. Without Web Audio it never
   *  calls. */
  onLevels(fn: (levels: number[]) => boolean | void, history: number[] = []): void {
    const stream = this.stream;
    if (!this.recorder || !stream || typeof AudioContext === "undefined") return;
    const ctx = new AudioContext();
    void ctx.resume().catch(() => {});
    const analyser = ctx.createAnalyser();
    // Each tick reads the newest fftSize samples: 4096 is ~85 ms of the 100 ms at 48 kHz.
    // 2048 (~43 ms) skipped over half of every tick, so soft speech read as silence
    // (2026-12-04 audit).
    analyser.fftSize = 4096;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const levels = [...history];
    const timer = setInterval(() => {
      // The same mic, still recording (a rotated segment is the same mic).
      const over = this.stream !== stream || !this.recording;
      if (!over) {
        analyser.getFloatTimeDomainData(samples);
        levels.push(Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length));
        noteVoice(levels[levels.length - 1], Math.min(...levels.slice(-ROOM_TICKS)));
        if (fn(levels) !== true) return;
      }
      clearInterval(timer);
      void ctx.close().catch(() => {});
    }, TICK_MS);
  }

  /** Calls `done` once, when the speaker has finished (or `noSpeechMs` passed with nothing
   *  said). Ends with the recording. Without Web Audio it never calls, and the recording
   *  runs until it's stopped by hand. `history`: levels heard before this was asked (a
   *  barge-in's), so the room is known from the first tick. */
  onSpeechEnd(
    done: (end: SpeechEnd) => void,
    noSpeechMs = NO_SPEECH_TICKS * TICK_MS,
    history: number[] = [],
  ): void {
    const noSpeechTicks = Math.round(noSpeechMs / TICK_MS);
    this.onLevels((levels) => {
      const end = speechEnd(levels, noSpeechTicks);
      if (end) done(end);
      return end !== null;
    }, history);
  }

  /** Stop and return the recorded audio (or null if nothing captured). */
  stop(): Promise<Blob | null> {
    return new Promise((resolve) => {
      const mr = this.recorder;
      if (!mr || mr.state === "inactive") {
        this.cleanup();
        resolve(null);
        return;
      }
      mr.onstop = () => {
        const type = mr.mimeType || "audio/webm";
        const blob = this.chunks.length ? new Blob(this.chunks, { type }) : null;
        this.cleanup();
        resolve(blob);
      };
      try {
        mr.stop();
      } catch {
        this.cleanup();
        resolve(null);
      }
    });
  }

  cancel(): void {
    try {
      this.recorder?.stop();
    } catch {
      /* ignore */
    }
    this.cleanup();
  }

  private cleanup(): void {
    this.dropOlder();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
  }
}

/** A recogniser's HTTP failure. The message is plain words for a toast ("Transcription
 *  failed: …"); the raw body stays in `detail` for logs. */
export class SttError extends Error {
  constructor(
    readonly provider: "Groq" | "Google Speech",
    readonly status: number,
    readonly detail: string,
  ) {
    super(sttReason(provider, status, detail));
    this.name = "SttError";
  }
}

/** A failed transcription in a few words: never the provider's raw JSON. */
function sttReason(provider: string, status: number, detail: string): string {
  if (status === 401 || status === 403)
    return `${provider} rejected the API key — check it in Settings.`;
  if (status === 429) return `${provider}'s speech limit is used up for now — try again shortly.`;
  if (status >= 500) return `${provider}'s speech service is having trouble (HTTP ${status}).`;
  const why = detail.match(/"message"\s*:\s*"([^"]{1,80})/)?.[1]?.replace(/\s+/g, " ");
  return `${provider} couldn't read the recording (HTTP ${status}${why ? `: ${why}` : ""}).`;
}

/** What a transcription failure says to the user: the plain reason, never raw transport
 *  or provider text. */
export function sttErrorText(err: unknown): string {
  if (err instanceof SttError) return err.message;
  const msg = String((err as Error)?.message ?? err ?? "");
  if (/^You're offline/.test(msg)) return msg;
  if (/^Network request|failed to fetch|timed? ?out|abort/i.test(msg))
    return "I couldn't reach the speech service — check the connection and try again.";
  return msg.length > 160 ? `${msg.slice(0, 157)}…` : msg;
}

/** Transcribe a recorded audio blob to text via Groq Whisper Large v3. `prompt: ""`
 *  sends none — the wake check needs Whisper unbiased toward writing "Hey JARVIS". */
export async function transcribeWithGroq(
  blob: Blob,
  groqKey: string,
  prompt = WHISPER_PROMPT,
  language: string | null = "en",
): Promise<string> {
  const type = blob.type || "";
  const ext = type.includes("wav") ? "wav" : type.includes("mp4") ? "m4a" : "webm";
  const form = new FormData();
  form.append("file", blob, `speech.${ext}`);
  form.append("model", WHISPER_MODEL);
  form.append("response_format", "json");
  if (language) form.append("language", language);
  form.append("temperature", "0");
  if (prompt) form.append("prompt", prompt);

  const res = await withRetry(() =>
    platformFetch()(GROQ_STT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${groqKey}` },
      body: form,
    }),
  );
  if (!res.ok) {
    throw new SttError("Groq", res.status, (await res.text()).slice(0, 400));
  }
  const json = (await res.json()) as { text?: string } | null;
  return (json?.text || "").trim();
}

/** Transcribe via Google Cloud Speech-to-Text v2 (Chirp model) using Vertex AI credentials. */
export async function transcribeWithVertex(
  blob: Blob,
  saJson: string,
  region = "us-central1",
  languageCodes: string[] = ["en-US"],
): Promise<string> {
  // Import dynamically to avoid circular deps at module load time
  const { getAccessToken, extractProjectId } = await import("../providers/vertexAuth");
  const project = extractProjectId(saJson);
  const token = await getAccessToken(saJson);

  // Convert blob to base64
  const buf = await blob.arrayBuffer();
  const audioBase64 = bytesToBase64(new Uint8Array(buf));

  const body = JSON.stringify({
    config: {
      autoDecodingConfig: {},
      model: "chirp_2",
      languageCodes,
      features: { enableAutomaticPunctuation: true },
    },
    content: audioBase64,
  });

  const url = `https://${region}-speech.googleapis.com/v2/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(region)}:recognize`;

  const res = await withRetry(() =>
    platformFetch()(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body,
    }),
  );

  if (!res.ok) {
    throw new SttError("Google Speech", res.status, (await res.text()).slice(0, 400));
  }

  const json = (await res.json()) as {
    results?: Array<{ alternatives?: Array<{ transcript?: string }> }>;
  } | null;
  const results = json?.results ?? [];
  const transcript = results
    .map((r) => r?.alternatives?.[0]?.transcript ?? "")
    .join(" ")
    .trim();
  return transcript;
}

/**
 * Transcribe via the best available backend, falling back to the other one.
 *
 * Groq Whisper Large v3 is tried first: it is markedly faster than Chirp,
 * which matters most right after the wake word. (The old docstring claimed
 * "Vertex Chirp > Groq Whisper" while the code did the opposite — the code's order
 * is the one that was actually wanted, so the comment is what was wrong.)
 *
 * The real bug was the missing FALLBACK: whichever backend was chosen, a failure
 * threw straight out even when working credentials for the other one were sitting
 * right there, so a Groq rate-limit took voice input down completely for a user who
 * also had a Vertex service account.
 */
export async function transcribe(
  blob: Blob,
  keys: {
    groqKey?: string;
    vertexSaJson?: string;
    prompt?: string;
    /** A "Hey Jarvis" clip: the wake prompt, not the command one. */
    wake?: boolean;
    /** Settings ▸ Voice ▸ Languages I speak (SpeechLanguages). */
    languages?: string;
  },
): Promise<string> {
  const options = speechOptions(keys.languages);
  // The Groq field may hold several keys, one per line; the whole string in the
  // Bearer header broke voice for anyone who pasted more than one.
  const groqKeys = splitKeys(keys.groqKey);
  const saJson = (keys.vertexSaJson || "").trim();
  if (!groqKeys.length && !saJson) {
    throw new Error(
      "Voice needs either a Vertex AI service account (recommended) or a Groq API key. Add one in Settings.",
    );
  }
  let failure: unknown;
  for (const groqKey of groqKeys) {
    try {
      return await transcribeWithGroq(
        blob,
        groqKey,
        keys.prompt ?? (keys.wake ? options.wakePrompt : options.prompt),
        options.whisperLanguage,
      );
    } catch (err) {
      failure = err;
      // Another key only helps when this one was refused or its limit is spent; a bad
      // recording or a dead connection fails the same on every key.
      if (!(err instanceof SttError && [401, 403, 429].includes(err.status))) break;
    }
  }
  if (failure !== undefined) {
    if (!saJson) throw failure;
    console.warn("Groq STT failed, falling back to Vertex Chirp:", failure);
  }
  return transcribeWithVertex(blob, saJson, undefined, options.chirpLanguages);
}

/**
 * Whisper (and Chirp) reliably "hallucinate" a short stock phrase when handed near-
 * silence or unintelligible noise — most often "Thank you." / "Thanks for watching!" /
 * "you" / "Bye." — because those dominate its training data's trailing frames. After
 * the wake word, an empty command window would otherwise fire one of these as a real
 * command (JARVIS replying to a phantom "thank you"). This screens them out. Kept to
 * whole-utterance matches so it never eats a genuine short command like "call mom".
 * "Okay" is also a real answer ("Shall I send it?"), so it goes through when the mic heard
 * speech (`heard`, useVoice); the wake check doesn't say, and still drops it.
 */
const HALLUCINATION_PHRASES = new Set([
  "thank you",
  "thank you.",
  "thanks",
  "thanks.",
  "thank you very much",
  "thanks for watching",
  "thanks for watching!",
  "thank you for watching",
  "thank you for watching.",
  "please subscribe",
  "you",
  "bye",
  "bye.",
  "bye bye",
  "goodbye",
  "so",
  "okay",
  "ok",
  "the",
  "i'm sorry",
  "silence",
  "[silence]",
  "[ silence ]",
  "music",
  "[music]",
  "[ music ]",
  "applause",
  "[applause]",
  "you're welcome",
  "see you next time",
]);

// The wake word may already be stripped, so match the prompt's tail. Each prompt
// (speechOptions) can come back on near-silence.
const PROMPT_ECHO =
  /^(hey jarvis )?(a voice command for a phone assistant|yeh phone assistant ke liye ek voice command hai|ek voice command hai)$/;

const REAL_ANSWERS = new Set(["okay", "ok"]);

export function isNoiseTranscript(text: string, heard = false): boolean {
  const norm = (text || "")
    .toLowerCase()
    .replace(/[.!?,;:"'”“]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return true;
  if (heard && REAL_ANSWERS.has(norm)) return false;
  return HALLUCINATION_PHRASES.has(norm) || PROMPT_ECHO.test(norm);
}

/*
 * A spoken request that ends on a joiner — "turn on the torch and", "…, then", "torch on
 * aur", a trailing comma — was cut by a pause in the middle of a chain: the pause ended
 * the recording, not the request (2026-12-04, "chained commands hardly work"). useVoice
 * listens on for the rest instead of running half of it. Kept here beside
 * isNoiseTranscript, not in the Rust core: like it, this screens what the recogniser wrote
 * before anything reaches the brain.
 */
/** What Whisper writes after a line that broke off: "and...", "and.", "and -". */
const BROKEN_OFF = /[\s.…!?\-–—]+$/;
/** The words that join the parts of one request: the core's `joiners!` (language.rs),
 *  which this screen runs before. `joiners.test.ts` checks they still agree. Not its
 *  "after that" / "afterwards": at the end of a line they mean "later". */
export const JOINERS = ["and", "then", "also", "aur", "phir", "fir"];
const JOINER = new RegExp(`(?:,|\\b(?:${[...JOINERS, "plus"].join("|")}))$`, "i");
/** Endings that only look like one: a name ("open Disney Plus", "Apple TV plus": Whisper
 *  capitalises the name before it) and Hinglish "a bit / one more" ("volume thoda aur"). */
const NOT_JOINED = [/\b[A-Z]\S*\s+[Pp]lus$/, /\b(?:thoda|ek|kuch)\s+aur$/i];

/** Does this transcript stop on a joiner, so more was coming? */
export function endsOnJoiner(text: string): boolean {
  const t = (text || "").replace(BROKEN_OFF, "");
  return JOINER.test(t) && !NOT_JOINED.some((re) => re.test(t));
}

/** A chain's first part (it ends on a joiner) and what was said after it, as one request.
 *  With nothing more said, the first part alone, its dangling joiner dropped. */
export function joinChain(first: string, rest: string): string {
  let t = (first || "").replace(BROKEN_OFF, "");
  const more = (rest || "").trim();
  if (more) return `${t} ${more}`;
  while (endsOnJoiner(t)) t = t.replace(JOINER, "").replace(BROKEN_OFF, "");
  return t.trim();
}

/** True when this WebView can capture microphone audio. */
export function micAvailable(): boolean {
  return (
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function" &&
    typeof window !== "undefined" &&
    "MediaRecorder" in window
  );
}
