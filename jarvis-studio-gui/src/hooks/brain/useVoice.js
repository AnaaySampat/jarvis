/* JARVIS's voice, both ways (WebView speech, platform/webspeech.ts + stt.ts).
 *
 * useSpeech — talking: mute, stop, and `speak` for lines outside a turn.
 * useVoice  — listening: push/tap-to-talk (mic → Groq Whisper / Vertex Chirp → brain),
 *             the phone's assistant button (AssistInbox.kt), and "Hey Jarvis". The wake
 *             word stays an app-global singleton (syncWakeWord): the effect only hands
 *             it the wanted config and never tears it down (CLAUDE.md rule 6). */

import { useCallback, useEffect, useRef, useState } from "react";
import { closeAssist, pollAssist } from "../../brain/platform";
import { webSpeechTTS } from "../../brain/platform/webspeech";
import {
  END_SILENCE_MS,
  MicRecorder,
  isNoiseTranscript,
  transcribe,
} from "../../brain/platform/stt";
import { syncWakeWord } from "../../brain/platform/wakeword";
import { saveStored } from "./storage";

// Longest a single push-to-talk recording may run before it sends itself. Without
// a ceiling a forgotten second tap leaves listeningRef true, and isBusy() reads it,
// so "Hey Jarvis" goes quietly dead for the rest of the session.
const MAX_LISTEN_MS = 30_000;

export function useSpeech({ setStatus, busyRef, listeningRef, listenStartingRef }) {
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false); // read inside async sendMessage (state would be stale)

  const setMute = useCallback((next) => {
    const v = Boolean(next);
    mutedRef.current = v;
    setMutedState(v);
    if (v) webSpeechTTS.stop(); // muting mid-sentence cuts current speech
  }, []);
  const stopSpeech = useCallback(() => {
    webSpeechTTS.stop();
    setStatus("idle");
  }, [setStatus]);

  // Speak a line via device TTS (unless muted). Used by the greeting + anywhere we
  // talk outside the sendMessage flow. Never gets the status stuck.
  const speak = useCallback(
    async (text) => {
      // Not into an open mic: the assistant button can start recording before the greeting.
      if (mutedRef.current || !text || listeningRef.current || listenStartingRef.current) return;
      try {
        setStatus("speaking");
        await webSpeechTTS.speak(text);
      } finally {
        if (!busyRef.current && !listeningRef.current) setStatus("idle");
      }
    },
    [setStatus, busyRef, listeningRef, listenStartingRef],
  );

  return { muted, mutedRef, setMute, stopSpeech, speak };
}

export function useVoice({
  stored,
  setStored,
  secretsReady,
  setStatus,
  busyRef,
  brainRef,
  listeningRef,
  listenStartingRef,
  voiceMarksRef,
  sendMessage,
  pushWarning,
  warmUp,
}) {
  const micRef = useRef(null); // MicRecorder (push-to-talk)
  const listenGenerationRef = useRef(0);
  // Hard ceiling on one push-to-talk recording (see startListen).
  const listenTimerRef = useRef(undefined);
  const finishListenRef = useRef(null);

  // ── Voice input (push-to-talk → mic → Groq Whisper → brain) ────────────────
  // `autoSend`: send when the speaker stops (tap-to-talk, assistant button). Hold-to-talk
  // callers leave it off and call finishListen on release.
  const startListen = useCallback(
    async ({ autoSend } = {}) => {
      if (busyRef.current || listeningRef.current || listenStartingRef.current) return false;
      if (!stored.groqKey && !stored.vertexSaJson) {
        pushWarning(
          "Voice input needs either a Vertex AI Service Account or Groq API key. Add one in Settings.",
        );
        return false;
      }
      const generation = ++listenGenerationRef.current;
      listenStartingRef.current = true;
      try {
        webSpeechTTS.stop(); // don't record JARVIS talking over you
        if (!micRef.current) micRef.current = new MicRecorder();
        await micRef.current.start();
        if (generation !== listenGenerationRef.current) {
          await micRef.current.stop();
          return false;
        }
        listeningRef.current = true;
        setStatus("listening");
        // The user talks for a few seconds: time enough to open the model's connection.
        warmUp?.();
        if (autoSend)
          micRef.current.onSpeechEnd(() => void finishListenRef.current?.({ auto: true }));
        // Tap-to-talk needs a second tap to send. If it never comes, listeningRef
        // stays true — and since isBusy() reads it, "Hey Jarvis" goes silently dead
        // for the rest of the session. Send what we have instead of hanging.
        clearTimeout(listenTimerRef.current);
        listenTimerRef.current = setTimeout(() => {
          void finishListenRef.current?.();
        }, MAX_LISTEN_MS);
        return true;
      } catch (e) {
        pushWarning("Couldn't access the microphone: " + (e?.message || e));
        listeningRef.current = false;
        setStatus("idle");
        return false;
      } finally {
        listenStartingRef.current = false;
      }
      // vertexSaJson is read above but was missing here, so a Vertex-only user (who
      // never gets a Groq key) kept the pre-hydration closure all session and the mic
      // refused to start.
    },
    [
      stored.groqKey,
      stored.vertexSaJson,
      pushWarning,
      busyRef,
      listeningRef,
      listenStartingRef,
      setStatus,
      warmUp,
    ],
  );

  const cancelListen = useCallback(async () => {
    listenGenerationRef.current++;
    clearTimeout(listenTimerRef.current);
    const wasListening = listeningRef.current;
    listeningRef.current = false;
    if (wasListening && micRef.current) {
      try {
        await micRef.current.stop();
      } catch {
        /* Discard, never transcribe. */
      }
    }
    if (wasListening && !busyRef.current) setStatus("idle");
  }, [listeningRef, busyRef, setStatus]);

  // Stop recording, transcribe, and send the recognised text as a turn.
  const finishListen = useCallback(
    async ({ auto } = {}) => {
      if (!listeningRef.current || !micRef.current) return;
      const heardAt = Date.now();
      clearTimeout(listenTimerRef.current);
      listeningRef.current = false;
      setStatus("thinking");
      let blob = null;
      try {
        blob = await micRef.current.stop();
      } catch {
        /* ignore */
      }
      if (!blob || (!stored.groqKey && !stored.vertexSaJson)) {
        setStatus("idle");
        return;
      }
      try {
        const text = await transcribe(blob, {
          groqKey: stored.groqKey,
          vertexSaJson: stored.vertexSaJson,
        });
        // An auto-send may have heard nothing: don't send what Whisper invents for silence.
        if (text && !(auto && isNoiseTranscript(text))) {
          voiceMarksRef.current = {
            heardAt,
            transcribedAt: Date.now(),
            silenceMs: auto ? END_SILENCE_MS : 0,
          };
          await sendMessage(text); // appends the user bubble + asks the brain
        } else {
          setStatus("idle");
        }
      } catch (e) {
        pushWarning("Transcription failed: " + (e?.message || e));
        setStatus("idle");
      }
    },
    [
      stored.groqKey,
      stored.vertexSaJson,
      sendMessage,
      pushWarning,
      listeningRef,
      setStatus,
      voiceMarksRef,
    ],
  );

  // startListen's auto-send timer needs finishListen, which is defined after it.
  useEffect(() => {
    finishListenRef.current = finishListen;
  }, [finishListen]);

  // Tap-to-talk: tap to start; it sends when you stop talking, or on a second tap.
  const triggerListen = useCallback(() => {
    if (listeningRef.current) finishListen();
    else startListen({ autoSend: true });
  }, [startListen, finishListen, listeningRef]);

  // The phone's assistant button (AssistInbox.kt): JARVIS comes forward already listening,
  // as a sheet over the app the user was in (`assistCompact`). The sheet is polled from
  // the first frame; the press waits for the Keystore keys, or a cold start would say
  // there's no voice key. Native drops a press after 20 s, and so does this.
  const [assistCompact, setAssistCompact] = useState(false);
  const assistPressRef = useRef(0);
  useEffect(() => {
    const tick = async () => {
      // Native leaves the sheet whenever JARVIS leaves the screen (MainActivity.onStop).
      if (document.visibilityState !== "visible") return setAssistCompact(false);
      const { pressed, compact } = await pollAssist();
      setAssistCompact(compact);
      if (pressed) assistPressRef.current = Date.now();
      if (!assistPressRef.current || !secretsReady || !brainRef.current) return;
      const fresh = Date.now() - assistPressRef.current < 20_000;
      assistPressRef.current = 0;
      if (!fresh) return;
      webSpeechTTS.stop(); // pressed over a spoken reply: stop talking and listen
      if (busyRef.current) await new Promise((resolve) => setTimeout(resolve, 200));
      if (busyRef.current) pushWarning("Still working on your last request — STOP cancels it.");
      else void startListen({ autoSend: true });
    };
    void tick();
    const id = setInterval(tick, 500);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [secretsReady, startListen, pushWarning, brainRef, busyRef]);

  // Leave the sheet: `full` opens the whole app, otherwise back to the app it covered.
  const leaveAssist = useCallback(async (full = false) => {
    setAssistCompact(await closeAssist(full));
  }, []);

  // ── "Hey Jarvis" wake word (on-device openWakeWord via tauri-plugin-phone) ──
  // Runs whenever the toggle is on and a transcription credential exists. The
  // native engine listens locally for free; on detection we record the command,
  // transcribe it (Groq Whisper or Vertex Chirp) and hand it to the brain.
  const [wakeTriggered, setWakeTriggered] = useState(0);
  const alwaysOn = stored.wakeWord !== false; // default ON once a key exists
  const setAlwaysOnMode = useCallback(
    (on) => {
      setStored((prev) => {
        const next = { ...prev, wakeWord: Boolean(on) };
        saveStored(next);
        return next;
      });
    },
    [setStored],
  );

  useEffect(() => {
    const groqKey = (stored.groqKey || "").trim();
    const saJson = (stored.vertexSaJson || "").trim();
    // Hand the desired state to the app-global singleton (brain/platform/wakeword).
    // We deliberately do NOT create/destroy the engine here or tear it down on
    // cleanup: the wake engine is an Android foreground service meant to outlive the
    // React tree, and coupling it to this effect's mount/unmount was the actual bug
    // (StrictMode + rapid startup re-renders tore its async native boot down
    // mid-flight, so start_wake_word never dispatched). syncWakeWord() is idempotent
    // by config signature — calling it every render is fine — and turns the engine
    // off itself when the toggle/keys go away (opts=null below).
    const wanted =
      alwaysOn && (groqKey || saJson)
        ? {
            groqKey,
            vertexSaJson: saJson,
            transcribe: (blob, o) => transcribe(blob, { groqKey, vertexSaJson: saJson, ...o }),
            isBusy: () => busyRef.current || listeningRef.current,
            onStatus: (s) => {
              if (s === "listening") setStatus("listening");
              else setStatus((cur) => (cur === "listening" ? "idle" : cur));
            },
            onCommand: (text) => {
              setWakeTriggered((n) => n + 1);
              void sendMessage(text);
            },
            onError: (msg) => pushWarning(`Wake word: ${msg}`),
            onFatal: (msg) => pushWarning(`“Hey Jarvis” stopped: ${msg}`),
          }
        : null;
    syncWakeWord(wanted);
    return undefined; // singleton owns lifecycle across re-renders — no teardown here
  }, [
    alwaysOn,
    stored.groqKey,
    stored.vertexSaJson,
    sendMessage,
    pushWarning,
    busyRef,
    listeningRef,
    setStatus,
  ]);

  return {
    startListen,
    cancelListen,
    finishListen,
    triggerListen,
    assistCompact,
    leaveAssist,
    wakeTriggered,
    alwaysOn,
    setAlwaysOnMode,
  };
}
