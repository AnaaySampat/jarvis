/* JARVIS's voice, both ways (WebView speech, platform/webspeech.ts + stt.ts).
 *
 * useSpeech — talking: mute, stop, and `speak` for lines outside a turn.
 * useVoice  — listening: push/tap-to-talk (mic → Groq Whisper / Vertex Chirp → brain),
 *             the phone's assistant button (AssistInbox.kt), "Hey Jarvis", and cutting a
 *             reply off by talking over it with earbuds in (barge-in, platform/bargeIn.ts).
 *             The wake word stays an app-global singleton (syncWakeWord): the effect only
 *             hands it the wanted config and never tears it down (CLAUDE.md rule 6). */

import { useCallback, useEffect, useRef, useState } from "react";
import { androidPlatform, assistScreen, closeAssist, pollAssist } from "../../brain/platform";
import { clearScreen, setScreen } from "../../brain/assistScreen";
import { onSpeechTrouble, webSpeechTTS } from "../../brain/platform/webspeech";
import {
  MicRecorder,
  endsOnJoiner,
  isNoiseTranscript,
  joinChain,
  sttErrorText,
  transcribe,
} from "../../brain/platform/stt";
import {
  cancelWakeCommand,
  syncWakeWord,
  withoutRepeatedWake,
} from "../../brain/platform/wakeword";
import { BargeInWatch } from "../../brain/platform/bargeIn";
import { saveStored } from "./storage";
import { BUSY_WARNING, SPEECH_STOP_WAIT_MS } from "./shared";

// Longest a single push-to-talk recording may run before it sends itself. Without
// a ceiling a forgotten second tap leaves listeningRef true, and isBusy() reads it,
// so "Hey Jarvis" goes quietly dead for the rest of the session.
const MAX_LISTEN_MS = 30_000;
// Listening for the rest of a chain (see sendHeard): the speaker stopped mid-sentence, so
// the rest comes at once or not at all. The wake capture's own no-speech limit, not
// tap-to-talk's 8 s, which a false "…then." would sit through before being sent.
const CHAIN_NO_SPEECH_MS = 4_000;
// Conversation mode's follow-up window: after a spoken reply to a spoken request, the mic
// stays open this long for a reply ("and tomorrow?") with no second "Hey Jarvis". Nothing
// said in it closes it quietly, and nothing is sent or transcribed. The core decides it
// (`handsFree.followUpMs`: longer with earbuds in); this is for when it isn't given.
const FOLLOW_UP_NO_SPEECH_MS = 5_000;
/** Said and shown when the mic was opened and nothing came of it. */
export const NOT_HEARD = "Didn't catch that.";
/** The warning's button for a refused microphone: JARVIS's own page in Android settings. */
const OPEN_PERMISSIONS = {
  label: "Open permissions",
  run: () => void androidPlatform.system.control("app_permissions"),
};

export function useSpeech({
  setStatus,
  busyRef,
  listeningRef,
  listenStartingRef,
  stored,
  setStored,
  pushWarning,
}) {
  // Mute survives a restart: it's kept in the stored config like the other switches.
  const [muted, setMutedState] = useState(() => stored?.muted === true);
  const mutedRef = useRef(stored?.muted === true); // read inside async sendMessage

  const setMute = useCallback(
    (next) => {
      const v = Boolean(next);
      mutedRef.current = v;
      setMutedState(v);
      if (v) webSpeechTTS.stop(); // muting mid-sentence cuts current speech
      setStored?.((prev) => {
        if ((prev.muted === true) === v) return prev;
        const saved = { ...prev, muted: v };
        saveStored(saved);
        return saved;
      });
    },
    [setStored],
  );

  // A phone whose speech engine never starts talking (webspeech.ts gives up after a few
  // seconds instead of showing "Speaking" for minutes) says so once.
  useEffect(() => {
    if (!pushWarning) return undefined;
    onSpeechTrouble(pushWarning);
    return () => onSpeechTrouble(null);
  }, [pushWarning]);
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
  wakeCaptureRef,
  sendMessage,
  pushWarning,
  warmUp,
  speak,
  status,
  handsFree,
}) {
  const micRef = useRef(null); // MicRecorder (push-to-talk)
  const listenGenerationRef = useRef(0);
  // A recording being written out: counts the cancels, so one that was cancelled meanwhile
  // is never sent (finishListen).
  const cancelsRef = useRef(0);
  const transcribingRef = useRef(false);
  // "Hey Jarvis" is recording the command: native does, and ends it by itself at a pause.
  const [wakeRecording, setWakeRecording] = useState(false);
  // Hard ceiling on one push-to-talk recording (see startListen).
  const listenTimerRef = useRef(undefined);
  const finishListenRef = useRef(null);
  // The first part of a chain the speaker paused in, while the mic records the rest.
  const chainRef = useRef(null);
  // True while the mic is open for a follow-up (FOLLOW_UP_NO_SPEECH_MS), not a request.
  const followUpRef = useRef(false);
  // True while the mic is open because of "Hey Jarvis" with no command after it.
  const afterWakeRef = useRef(false);
  // True while the mic records a request that cut a reply off (barge-in), for the timings.
  const cutInRef = useRef(false);
  // Read when a reply finishes: the setting at that moment, not when the turn began.
  const conversationRef = useRef(false);
  useEffect(() => {
    conversationRef.current = Boolean(stored.conversationMode);
  }, [stored.conversationMode]);
  // The hands-free decision for the route now (useHandsFree): the follow-up window and
  // barge-in. Without one, conversation mode alone opens a 5 s window, as before.
  const handsFreeRef = useRef(handsFree);
  useEffect(() => {
    handsFreeRef.current = handsFree;
  }, [handsFree]);

  // ── Voice input (push-to-talk → mic → Groq Whisper → brain) ────────────────
  // `autoSend`: send when the speaker stops (tap-to-talk, assistant button). Hold-to-talk
  // callers leave it off and call finishListen on release. `chain`: the first part of a
  // chain cut by a pause; finishListen sends it with what this recording hears.
  // `followUp`: the window after a spoken reply (FOLLOW_UP_NO_SPEECH_MS). `afterWake`: "Hey
  // Jarvis" came with no command, and this is for it.
  const startListen = useCallback(
    async ({ autoSend, chain, followUp, afterWake } = {}) => {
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
        chainRef.current = chain || null;
        followUpRef.current = Boolean(followUp);
        afterWakeRef.current = Boolean(afterWake);
        setStatus("listening");
        // The user talks for a few seconds: time enough to open the model's connection.
        warmUp?.();
        if (autoSend)
          micRef.current.onSpeechEnd(
            (end) => void finishListenRef.current?.({ auto: true, end }),
            chain
              ? CHAIN_NO_SPEECH_MS
              : followUp
                ? (handsFreeRef.current?.followUpMs ?? FOLLOW_UP_NO_SPEECH_MS)
                : undefined,
          );
        // Tap-to-talk needs a second tap to send. If it never comes, listeningRef
        // stays true — and since isBusy() reads it, "Hey Jarvis" goes silently dead
        // for the rest of the session. Send what we have instead of hanging.
        clearTimeout(listenTimerRef.current);
        listenTimerRef.current = setTimeout(() => {
          void finishListenRef.current?.();
        }, MAX_LISTEN_MS);
        return true;
      } catch (e) {
        pushWarning("Couldn't access the microphone: " + (e?.message || e), OPEN_PERMISSIONS);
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

  // Nothing that was said is sent: not what is being recorded (here or by "Hey Jarvis"),
  // and not a recording that is just being written out. Stop comes here too.
  const cancelListen = useCallback(async () => {
    listenGenerationRef.current++;
    cancelsRef.current++;
    cancelWakeCommand();
    clearTimeout(listenTimerRef.current);
    const wasListening = listeningRef.current;
    const wasWriting = transcribingRef.current;
    transcribingRef.current = false;
    listeningRef.current = false;
    chainRef.current = null; // cancelled: the first part goes too
    followUpRef.current = false;
    cutInRef.current = false;
    if (wasListening && micRef.current) {
      try {
        await micRef.current.stop();
      } catch {
        /* Discard, never transcribe. */
      }
    }
    if ((wasListening || wasWriting) && !busyRef.current) setStatus("idle");
  }, [listeningRef, busyRef, setStatus]);

  // Every spoken request goes out here: tap-to-talk, the assistant button and "Hey
  // Jarvis". `heard` (when it was heard, for the turn timings) also marks it as said
  // aloud, so the reply stays short (`spoken`, brain/index.ts). One that a pause ended
  // (`cut`) on a joiner — "turn on the torch and" — was cut mid-chain, not finished
  // (2026-12-04, "chained commands hardly work"): the mic opens again at once, as for
  // tap-to-talk, and finishListen sends both parts as one request. A second tap or a
  // released hold is the user's own end and isn't second-guessed.
  // In conversation mode, or hands-free with earbuds in, a reply read out to the end opens
  // the mic again for a follow-up (`handsFree.followUpMs`), while JARVIS is on screen (a
  // hidden WebView can't record).
  const sendHeard = useCallback(
    async (text, heard, cut) => {
      if (cut && endsOnJoiner(text)) {
        if (await startListen({ autoSend: true, chain: text })) return;
        text = joinChain(text, ""); // the mic wouldn't open: the first part alone
      }
      if (!text) {
        setStatus((cur) => (cur === "thinking" ? "idle" : cur));
        return;
      }
      voiceMarksRef.current = heard;
      // Appends the user bubble + asks the brain.
      await sendMessage(text, undefined, undefined, false, {
        onReplySpoken: () => {
          const hf = handsFreeRef.current;
          const open = hf ? hf.followUp : conversationRef.current;
          if (open && document.visibilityState === "visible")
            void startListen({ autoSend: true, followUp: true });
        },
      });
    },
    [startListen, sendMessage, setStatus, voiceMarksRef],
  );

  // Stop recording, transcribe, and send the recognised text as a turn. `end`: how the
  // speaker stopped, when the recording ended by itself (MicRecorder.onSpeechEnd).
  const finishListen = useCallback(
    async ({ auto, end } = {}) => {
      if (!listeningRef.current || !micRef.current) return;
      const heardAt = Date.now();
      const chain = chainRef.current;
      chainRef.current = null;
      const followUp = followUpRef.current;
      followUpRef.current = false;
      const afterWake = afterWakeRef.current;
      afterWakeRef.current = false;
      const cutIn = cutInRef.current;
      cutInRef.current = false;
      clearTimeout(listenTimerRef.current);
      listeningRef.current = false;
      // Perhaps only "Hey Jarvis" again: it goes on listening then, and must not look as if
      // it had stopped and started over.
      if (!afterWake) setStatus("thinking");
      const cancels = cancelsRef.current;
      transcribingRef.current = true;
      let blob = null;
      try {
        blob = await micRef.current.stop();
      } catch {
        /* ignore */
      }
      let text = "";
      let failed = false;
      // Nothing said after a chain's first part, or in a follow-up window: don't pay the
      // recogniser to invent something.
      const silent = Boolean((chain || followUp) && end && !end.heard);
      if (blob && (stored.groqKey || stored.vertexSaJson) && !silent) {
        try {
          text = await transcribe(blob, {
            groqKey: stored.groqKey,
            vertexSaJson: stored.vertexSaJson,
            languages: stored.speechLanguages,
          });
        } catch (e) {
          failed = true;
          if (cancels === cancelsRef.current)
            pushWarning("Transcription failed: " + sttErrorText(e));
        }
      }
      if (cancels !== cancelsRef.current) return;
      transcribingRef.current = false;
      // An auto-send may have heard nothing: don't send what Whisper invents for silence.
      // "Okay" answers a question when someone did speak, but is never the rest of a chain.
      if ((auto || chain) && isNoiseTranscript(text, !chain && end?.heard === true)) text = "";
      // "Hey Jarvis" said again, by someone who thought the first wasn't heard: not part of
      // the request, and on its own not a request at all (2026-12-23: "Hello Jarvis!" went
      // to the model while the user was still about to ask). Keep listening.
      if (afterWake && text) {
        text = withoutRepeatedWake(text);
        if (!text && (await startListen({ autoSend: true, afterWake: true }))) return;
      }
      if (afterWake) setStatus("thinking");
      // A chain's first part goes with what came after it, or alone without its joiner.
      if (chain) text = joinChain(chain, text);
      await sendHeard(
        text,
        {
          heardAt,
          transcribedAt: Date.now(),
          silenceMs: end?.silenceMs ?? 0,
          ...(followUp ? { followUp: true } : {}),
          ...(cutIn ? { cutIn: true } : {}),
        },
        auto,
      );
      // The mic was opened and nothing came of it: say so, rather than go quiet (a failed
      // transcription has already said why). Not for a follow-up window, which closes
      // quietly when nothing is said in it.
      if (!text && !failed && !followUp) {
        pushWarning(NOT_HEARD);
        void speak?.(NOT_HEARD);
      }
    },
    [
      stored.groqKey,
      stored.vertexSaJson,
      stored.speechLanguages,
      sendHeard,
      startListen,
      pushWarning,
      listeningRef,
      setStatus,
      speak,
    ],
  );

  // startListen's auto-send timer needs finishListen, which is defined after it.
  useEffect(() => {
    finishListenRef.current = finishListen;
  }, [finishListen]);

  // Tap-to-talk: tap to start; it sends when you stop talking, or on a second tap.
  const triggerListen = useCallback(() => {
    if (listeningRef.current) finishListen();
    // "Hey Jarvis" is recording already; a second microphone would hear it twice.
    else if (!wakeCaptureRef.current) startListen({ autoSend: true });
  }, [startListen, finishListen, listeningRef, wakeCaptureRef]);

  // A voice request that comes while JARVIS is busy (the assistant button, "Hey Jarvis"):
  // a reply being spoken stops, so the request can be heard; a turn still working says
  // so, and the request is dropped, never queued. True once JARVIS is free to listen.
  // `wake`: "Hey Jarvis", whose command native records whatever JS says: it goes ahead
  // over a working turn too, for sendMessage to run if it's a switch that may run
  // alongside (torch, volume, Do Not Disturb) or turn away with the warning if not.
  const freeToListen = useCallback(
    async ({ wake = false } = {}) => {
      webSpeechTTS.stop(); // over a spoken reply: stop talking and listen
      if (busyRef.current) await new Promise((resolve) => setTimeout(resolve, 200));
      if (busyRef.current && !wake) pushWarning(BUSY_WARNING);
      return wake || !busyRef.current;
    },
    [busyRef, pushWarning],
  );

  // ── Barge-in: cut a reply off by talking over it (hands-free with earbuds) ──
  // While a reply is read on a route where the mic hears little of JARVIS (earbuds or a
  // wired headset, never the loudspeaker: core `voice.hands_free`), the WebView mic waits
  // for the user to start talking (platform/bargeIn.ts). When they do, the reading stops,
  // the turn reading it lets go, and the recording, already holding their first words,
  // carries on as an ordinary tap-to-talk one: it sends when they stop. A tap, the
  // assistant button or a "Hey Jarvis" command already recording wins; the barge-in's
  // recording is then dropped, never transcribed.
  const takeBargeIn = useCallback(
    async (recorder, levels) => {
      if (listeningRef.current || listenStartingRef.current || wakeCaptureRef.current) {
        recorder.cancel();
        return;
      }
      // From here a wake heard is already being recorded here: it's dropped (onBusy).
      listenStartingRef.current = true;
      try {
        webSpeechTTS.stop();
        const until = Date.now() + SPEECH_STOP_WAIT_MS;
        while (busyRef.current && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        if (busyRef.current || listeningRef.current || wakeCaptureRef.current) {
          recorder.cancel();
          return;
        }
        listenGenerationRef.current += 1;
        micRef.current = recorder;
        listeningRef.current = true;
        chainRef.current = null;
        followUpRef.current = false;
        afterWakeRef.current = false;
        cutInRef.current = true;
        setStatus("listening");
        warmUp?.();
        recorder.onSpeechEnd(
          (end) => void finishListenRef.current?.({ auto: true, end }),
          undefined,
          levels,
        );
        clearTimeout(listenTimerRef.current);
        listenTimerRef.current = setTimeout(() => {
          void finishListenRef.current?.();
        }, MAX_LISTEN_MS);
      } finally {
        listenStartingRef.current = false;
      }
    },
    [busyRef, listeningRef, listenStartingRef, wakeCaptureRef, setStatus, warmUp],
  );
  const takeBargeInRef = useRef(takeBargeIn);
  useEffect(() => {
    takeBargeInRef.current = takeBargeIn;
  }, [takeBargeIn]);
  const bargeRef = useRef(null); // one BargeInWatch for the app's life
  const bargeIn = handsFree?.bargeIn === true;
  useEffect(() => {
    bargeRef.current ??= new BargeInWatch({
      onBargeIn: (recorder, levels) => void takeBargeInRef.current(recorder, levels),
    });
    const watch = bargeRef.current;
    // Leaving the screen mid-reply stops the listening; coming back resumes it.
    const sync = () => {
      if (status === "speaking" && bargeIn && document.visibilityState === "visible")
        void watch.start();
      else watch.stop();
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [status, bargeIn]);
  useEffect(() => () => bargeRef.current?.stop(), []);

  // The phone's assistant button (AssistInbox.kt): JARVIS comes forward already listening,
  // as a sheet over the app the user was in (`assistCompact`). The sheet is polled from
  // the first frame; the press waits for the Keystore keys, or a cold start would say
  // there's no voice key. Native drops a press after 20 s, and so does this.
  const [assistCompact, setAssistCompact] = useState(false);
  const assistPressRef = useRef(0);
  const compactRef = useRef(false);
  useEffect(() => {
    // "This": a sheet that opens takes what native read of the app under it; one that
    // closes drops it (assistScreen.ts).
    const sheet = (compact) => {
      if (compact === compactRef.current) return;
      compactRef.current = compact;
      if (!compact) return clearScreen();
      void assistScreen()
        .then((screen) => {
          if (compactRef.current) setScreen(screen);
        })
        .catch(() => setScreen(null));
    };
    const tick = async () => {
      // Native leaves the sheet whenever JARVIS leaves the screen (MainActivity.onStop).
      if (document.visibilityState !== "visible") {
        sheet(false);
        return setAssistCompact(false);
      }
      const { pressed, compact } = await pollAssist();
      sheet(compact);
      setAssistCompact(compact);
      if (pressed) assistPressRef.current = Date.now();
      if (!assistPressRef.current || !secretsReady || !brainRef.current) return;
      const fresh = Date.now() - assistPressRef.current < 20_000;
      assistPressRef.current = 0;
      if (!fresh) return;
      if (await freeToListen()) void startListen({ autoSend: true });
    };
    void tick();
    const id = setInterval(tick, 500);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [secretsReady, startListen, freeToListen, brainRef]);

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
  // The wake singleton keeps the callbacks it was started with, so it reaches these
  // through a ref that always holds the current ones.
  const wakeHandlersRef = useRef(null);
  useEffect(() => {
    wakeHandlersRef.current = { sendHeard, freeToListen, startListen, speak };
  }, [sendHeard, freeToListen, startListen, speak]);
  // Read at each wake, so changing Languages I speak doesn't restart the engine.
  const speechLanguagesRef = useRef(stored.speechLanguages);
  useEffect(() => {
    speechLanguagesRef.current = stored.speechLanguages;
  }, [stored.speechLanguages]);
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
            transcribe: (blob, o) =>
              transcribe(blob, {
                groqKey,
                vertexSaJson: saJson,
                languages: speechLanguagesRef.current,
                ...o,
              }),
            isBusy: () => busyRef.current || listeningRef.current,
            // While the tap-to-talk mic is open it is already recording what's said.
            onBusy: async () =>
              !listeningRef.current &&
              !listenStartingRef.current &&
              Boolean(await wakeHandlersRef.current?.freeToListen({ wake: true })) &&
              !listeningRef.current,
            // While the command is recorded a working turn holds its reply (useChatTurns),
            // and gets its "thinking" back after.
            onStatus: (s) => {
              wakeCaptureRef.current = s === "listening";
              setWakeRecording(s === "listening");
              if (s === "listening") setStatus("listening");
              else
                setStatus((cur) =>
                  cur === "listening" ? (busyRef.current ? "thinking" : "idle") : cur,
                );
            },
            // The wake capture always ends by itself (a pause, nothing said, its ceiling),
            // so a command that stops on a joiner listens on for the rest (sendHeard).
            onCommand: (text, heard) => {
              setWakeTriggered((n) => n + 1);
              void wakeHandlersRef.current?.sendHeard(text, heard, true);
            },
            onError: (msg) => pushWarning(`Wake word: ${msg}`),
            onFatal: (msg) => pushWarning(`“Hey Jarvis” stopped: ${msg}`),
            onMicDenied: () =>
              pushWarning(
                "“Hey Jarvis” needs the microphone. Allow it in JARVIS's permissions.",
                OPEN_PERMISSIONS,
              ),
            onNotHeard: () => {
              pushWarning(NOT_HEARD);
              void wakeHandlersRef.current?.speak?.(NOT_HEARD);
            },
            // "Hey Jarvis" and a pause, and the engine can't record on: the mic, as a tap would.
            onWakeOnly: () =>
              void wakeHandlersRef.current?.startListen({ autoSend: true, afterWake: true }),
          }
        : null;
    syncWakeWord(wanted);
    return undefined; // singleton owns lifecycle across re-renders — no teardown here
  }, [
    alwaysOn,
    stored.groqKey,
    stored.vertexSaJson,
    pushWarning,
    busyRef,
    listeningRef,
    listenStartingRef,
    wakeCaptureRef,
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
    wakeRecording,
    alwaysOn,
    setAlwaysOnMode,
  };
}
