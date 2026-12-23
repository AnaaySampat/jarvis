/* Turns: everything that puts a request in front of the in-app brain and shows its
 * reply in the chat — typed or spoken (`sendMessage`), attachments (`sendUpload`),
 * quick actions, saved-workflow checks/resumes, and commands the paired PC sends
 * (`phone.command`). One turn at a time, gated by the shared `busyRef`. Also the
 * modes that shape the next turn: PC command mode, the picked agent, "search the web". */

import { useCallback, useEffect, useRef, useState } from "react";
import { WorkflowJournal } from "../../brain/workflow";
import { webSpeechTTS } from "../../brain/platform/webspeech";
import { timingLine } from "../../brain/turnTiming";
import { fileKind, PDF_CAP, textFile } from "../../brain/attachments";
import { screenFile } from "../../brain/assistScreen";
import { rememberChatFile } from "../../brain/chatFiles";
import { isOnline, publicChatError } from "../useChatActivity";
import { chatFailure } from "../../brain/chatFailure";
import { fileBase64, shrinkToJpeg } from "./media";
import {
  BUSY_WARNING,
  PC_COMMAND_WAIT_MS,
  SPEECH_STOP_WAIT_MS,
  WAKE_CAPTURE_WAIT_MS,
  settleOrStop,
} from "./shared";

/** The journal run a request sent at `sentAt` opened (the first one since then). */
export function turnRun(sentAt) {
  return new WorkflowJournal()
    .list()
    .filter((r) => (r.metrics?.started_at_ms ?? 0) >= sentAt)
    .sort((a, b) => a.metrics.started_at_ms - b.metrics.started_at_ms)[0];
}

export function useChatTurns({
  brainRef,
  busyRef,
  userInteractedRef,
  mutedRef,
  voiceMarksRef,
  spokenTurnRef,
  wakeCaptureRef,
  phoneTaskStopRef,
  turnAbortRef,
  storedRef,
  secretsReady = true,
  pcRef,
  pcCommandRef,
  setStatus,
  beginChat,
  pushWarning,
  sendConfig,
  handsFreeRef,
}) {
  // While the Remote Desktop live view is open, every command (typed OR spoken)
  // is meant for the PC on screen — so it goes STRAIGHT to the desktop's own
  // JARVIS as a task, bypassing the phone brain's routing entirely. The phone
  // LLM deciding whether to forward was exactly how "open Windows Explorer"
  // got a "web-based tasks only" refusal: the desktop can do it, the phone
  // model just never handed it over. A mode flag, not a prop, so the mic
  // transcription path routes identically to the text bar.
  const pcCommandModeRef = useRef(false);
  const setPcCommandMode = useCallback((on) => {
    pcCommandModeRef.current = Boolean(on);
  }, []);

  // The agent row (brain/agents.ts): the picked agent gets what the user types or says
  // while agent mode is on. Not saved — a restart is back on Auto. Composed turns (a
  // routine run, a photo, a shared link: the ones with a `display`) stay with Auto.
  const [activeAgent, setActiveAgent] = useState("auto");
  const activeAgentRef = useRef("auto");

  // `display` is what the user's bubble shows when it isn't what the brain gets — a
  // routine run sends its steps but reads "Run bedtime". It's saved with the turn.
  // `photo` is a JPEG data URL the user attached (see sendUpload). `action` is an already
  // decided tool call (a shared link): it goes to dispatch with no model turn.
  // The last few requests' timings (brain/turnTiming.ts), shown in the Tasks sheet.
  const [turnTimings, setTurnTimings] = useState([]);
  // The home bar's "Search the web": it applies to the next request, typed or spoken, and
  // then switches itself off. The brain is asked in so many words (which also offers it
  // web_search); the user's bubble shows only what they said.
  const [searchNext, setSearchNextState] = useState(false);
  const searchNextRef = useRef(false);
  const setSearchNext = useCallback((on) => {
    searchNextRef.current = Boolean(on);
    setSearchNextState(Boolean(on));
  }, []);
  // True while a turn's reply is being read out: the one part of a busy turn a new request
  // may cut short, as a spoken one does (useVoice freeToListen). Typed on the home bar it
  // used to be dropped without a word, and a long reply is read for minutes.
  const replySpeakingRef = useRef(false);
  const [keys] = useState(() => {
    let ready;
    const loaded = new Promise((resolve) => {
      ready = resolve;
    });
    return { loaded, ready };
  });
  useEffect(() => {
    if (secretsReady) keys.ready();
  }, [keys, secretsReady]);

  /** `options`: `action` (a spec to run instead of asking), `file` (an attachment),
   *  `routine` (the name of the saved routine this turn runs), `onReplySpoken` (called once
   *  the turn is over when its reply was read out to the end: not muted, stopped or cut
   *  short). Resolves false at once when nothing was sent (empty, or JARVIS is still
   *  working on the last request, which a warning says). Once the turn is over: true when
   *  it was answered, "error" when it ended in an error, null when it was STOPped (the
   *  user's call, so a routine run isn't retried: useAutoTurns). */
  const sendMessage = useCallback(
    async (text, display, photo, targetPc = false, options = {}) => {
      const { action, routine, onReplySpoken } = options;
      // From the assistant sheet with its "Reading: <app>" chip on, what was on screen
      // rides along ("This", assistScreen.ts). Never with another attachment, an action
      // or a request for the PC.
      const file = options.file ?? (!action && !photo && !targetPc ? screenFile() : undefined);
      let t = (text || "").trim();
      const voice = voiceMarksRef.current;
      voiceMarksRef.current = null;
      if (!t || !brainRef.current) return false;
      // A switch that leaves the screen alone (torch, volume, Do Not Disturb: brain
      // runsAlongside) runs beside a turn still working or reading its reply, which goes
      // on. Only a plain request: not a routine, a photo, a file, a shared link or the PC.
      const plain =
        !display &&
        !photo &&
        !action &&
        (!file || file.kind === "screen") &&
        !targetPc &&
        !pcCommandModeRef.current &&
        !searchNextRef.current;
      if (busyRef.current && plain && brainRef.current.runsAlongside?.(t)) {
        const chat = await beginChat(t);
        let reply;
        try {
          reply = await brainRef.current.askAlongside(t, chat.request);
        } catch (err) {
          reply = publicChatError(err);
        }
        // Not available after all (a step didn't validate): nothing ran.
        await chat.finish(reply ?? BUSY_WARNING);
        // Said aloud, answered aloud, unless the working turn is reading its own reply.
        if (voice && reply && !mutedRef.current && !replySpeakingRef.current)
          void webSpeechTTS.speak(reply);
        return true;
      }
      if (busyRef.current && replySpeakingRef.current) {
        // Only reading its reply: stop, and go once that turn lets go.
        void webSpeechTTS.stop();
        const until = Date.now() + SPEECH_STOP_WAIT_MS;
        while (busyRef.current && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      if (busyRef.current) {
        pushWarning(BUSY_WARNING);
        return false;
      }
      // Only a plain request: a routine run, a photo or a shared link has its own display.
      if (searchNextRef.current && !display && !action) {
        display = t;
        t = `Search the web for this: ${t}`;
        setSearchNext(false);
      }
      const sentAt = Date.now();
      // In the car (hands-free with earbuds on, useHandsFree) every reply is kept short and
      // speakable, typed or not, and the model is told nothing may need a look or a tap.
      const driving = handsFreeRef?.current?.driving === true;
      phoneTaskStopRef.current = false;
      // This turn's own STOP (useTaskStops fires it): it cancels the model call in flight,
      // and the turn runs nothing new after it.
      const stop = new AbortController();
      turnAbortRef.current = stop;
      userInteractedRef.current = true;
      busyRef.current = true;
      // A long task this turn starts says so aloud only when the user spoke (useBrain).
      if (spokenTurnRef) spokenTurnRef.current = Boolean(voice);
      setStatus("thinking");
      const onPc = !action && (targetPc || pcCommandModeRef.current);
      const spec =
        action || (onPc ? { type: "pc_task", goal: t, kind: "auto", picked: true } : null);
      // History keeps that a file was attached, never what it said (attachments.ts).
      const chat = await beginChat(
        file ? `${t} [${file.kind === "screen" ? "screen" : "file attached"}: ${file.name}]` : t,
        display || (onPc ? `💻 On your PC: ${t}` : undefined),
        photo,
        false,
        routine,
      );
      let spoken;
      let answered = false;
      const request = { ...chat.request, signal: stop.signal, ...(routine ? { routine } : {}) };
      try {
        if (!spec && !secretsReady) {
          await settleOrStop(keys.loaded, stop.signal, 0);
          if (stop.signal.aborted) throw stop.signal.reason;
        }
        const work = spec
          ? brainRef.current
              .executeAction(spec, request)
              .then((result) => result.summary || "No confirmation came back.")
          : brainRef.current.ask(
              t,
              display,
              photo ? [photo.slice(photo.indexOf(",") + 1)] : undefined,
              storedRef.current.agentMode === true && !display ? activeAgentRef.current : "auto",
              {
                ...request,
                ...(voice || driving ? { spoken: true } : {}),
                ...(driving ? { driving: true } : {}),
                ...(file ? { file } : {}),
              },
            );
        const out = await settleOrStop(work, stop.signal);
        if (out.stopped) work.catch(() => {}); // still winding down; its answer is dropped
        spoken = out.stopped ? "Stopped." : out.value;
        answered = !out.stopped;
        await chat.finish(spoken);
      } catch (err) {
        if (stop.signal.aborted) {
          spoken = "Stopped.";
          await chat.finish(spoken);
        } else {
          // In plain words, with the one button that fixes it (brain/chatFailure.ts).
          // "Try again" resends a plain request only; anything else has no such button.
          const failure = chatFailure(err, { online: isOnline(), acted: chat.acted?.() ?? true });
          const resend = !spec && !photo && !file && !routine;
          const fix =
            failure.fix === "retry"
              ? resend
                ? { fix: "retry", retry: { text: t, ...(display ? { display } : {}) } }
                : undefined
              : failure.fix
                ? { fix: failure.fix }
                : undefined;
          spoken = failure.text;
          await chat.finish(spoken, fix);
        }
      }
      if (turnAbortRef.current === stop) turnAbortRef.current = null;
      const answeredAt = Date.now();
      let heardToEnd;
      try {
        // "Hey Jarvis" heard while this turn worked: its command is still being recorded,
        // and a reply read now would be recorded with it. Read once the recording ends.
        const until = Date.now() + WAKE_CAPTURE_WAIT_MS;
        while (wakeCaptureRef?.current && Date.now() < until && !stop.signal.aborted)
          await new Promise((r) => setTimeout(r, 50));
        // A stopped turn is not read out: STOP means quiet.
        const speaks = !mutedRef.current && Boolean(spoken) && !stop.signal.aborted;
        // Speech first: the timing line reads the whole journal, and the answer shouldn't
        // wait on diagnostics.
        const speakingAt = speaks ? Date.now() : undefined;
        let speech;
        if (speaks) {
          setStatus("speaking");
          replySpeakingRef.current = true;
          speech = webSpeechTTS.speak(spoken);
        }
        try {
          // The request's own journal run carries its model/tool/review split.
          const run = turnRun(sentAt);
          const line = timingLine(
            { ...voice, text: t, sentAt, answeredAt, speakingAt },
            run?.metrics,
          );
          setTurnTimings((prev) => [...prev, line].slice(-8));
        } catch {
          /* Timing is diagnostics only. */
        }
        heardToEnd = (await speech) === true;
      } finally {
        replySpeakingRef.current = false;
        if (spokenTurnRef) spokenTurnRef.current = false;
        busyRef.current = false;
        setStatus("idle");
      }
      if (heardToEnd && !stop.signal.aborted) onReplySpoken?.();
      return stop.signal.aborted ? null : answered ? true : "error";
    },
    [
      beginChat,
      setSearchNext,
      pushWarning,
      voiceMarksRef,
      spokenTurnRef,
      wakeCaptureRef,
      busyRef,
      brainRef,
      phoneTaskStopRef,
      turnAbortRef,
      userInteractedRef,
      setStatus,
      storedRef,
      keys,
      secretsReady,
      mutedRef,
      handsFreeRef,
    ],
  );

  const checkWorkflowTask = useCallback(
    async (task) => {
      if (busyRef.current || !brainRef.current)
        throw new Error("Wait for the current task to finish.");
      busyRef.current = true;
      try {
        return await brainRef.current.checkWorkflow(task.workflowId);
      } finally {
        busyRef.current = false;
      }
    },
    [busyRef, brainRef],
  );

  const resumeWorkflowTask = useCallback(
    async (task, token) => {
      if (busyRef.current || !brainRef.current)
        throw new Error("Wait for the current task to finish.");
      busyRef.current = true;
      phoneTaskStopRef.current = false;
      const stop = new AbortController();
      turnAbortRef.current = stop;
      setStatus("thinking");
      const chat = await beginChat(`Continue saved task: ${task.goal}`);
      try {
        const reply = await brainRef.current.resumeWorkflow(task.workflowId, token, {
          ...chat.request,
          signal: stop.signal,
        });
        await chat.finish(reply);
        return reply;
      } catch (error) {
        await chat.finish(publicChatError(error));
        throw new Error(publicChatError(error), { cause: error });
      } finally {
        if (turnAbortRef.current === stop) turnAbortRef.current = null;
        busyRef.current = false;
        setStatus("idle");
      }
    },
    [beginChat, busyRef, brainRef, phoneTaskStopRef, turnAbortRef, setStatus],
  );

  // ── Commands from the paired PC (desktop phone_link.py) ────────────────────────
  // "Set an alarm on my phone", said at the PC or sent to it on WhatsApp — maybe from
  // someone else's phone the user allowed. The link already proved it's the paired PC
  // (pc.ts verifies every host message). It runs as a turn limited to FROM_PC_TOOLS and
  // is shown in the chat; the answer goes back on the same link, `ok` from the tools'
  // own results. Not spoken: nobody may be holding the phone.
  const pcCommandsSeenRef = useRef(new Set());
  const runPcCommand = useCallback(
    async (data) => {
      const pc = pcRef.current;
      const id = typeof data?.id === "string" ? data.id.slice(0, 64) : "";
      const text = typeof data?.text === "string" ? data.text.trim().slice(0, 500) : "";
      if (!pc || !id || !text || pcCommandsSeenRef.current.has(id)) return;
      pcCommandsSeenRef.current.add(id);
      const answer = (ok, reply) => void pc.signalConfirmed("phone.result", { id, ok, reply });
      if (storedRef.current?.pcCommands === false) {
        answer(false, "This phone is set not to take requests from the PC (Devices ▸ Your PC).");
        return;
      }
      // One turn at a time: give one in progress a little while to finish.
      const until = Date.now() + PC_COMMAND_WAIT_MS;
      while (busyRef.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (busyRef.current || !brainRef.current) {
        answer(false, "The phone is busy with another request — try again in a moment.");
        return;
      }
      busyRef.current = true;
      setStatus("thinking");
      const chat = await beginChat(text, `💻 From your PC: ${text}`, undefined, true);
      phoneTaskStopRef.current = false;
      let ok = false;
      let reply;
      try {
        const res = await brainRef.current.askFromPc(text, chat.request);
        ok = res.ok;
        reply = res.reply;
      } catch (err) {
        reply = publicChatError(err);
      } finally {
        busyRef.current = false;
        setStatus("idle");
      }
      await chat.finish(reply);
      answer(ok, reply);
    },
    [beginChat, pcRef, storedRef, busyRef, brainRef, setStatus, phoneTaskStopRef],
  );
  useEffect(() => {
    pcCommandRef.current = runPcCommand;
  }, [runPcCommand, pcCommandRef]);

  // A photo for JARVIS to look at, from the chat's attach button.
  // A photo, a PDF (read by Gemini) or a text file (read here). One place for the chat's
  // paperclip and the home bar's +.
  const sendUpload = useCallback(
    async (file, prompt) => {
      if (busyRef.current || !file) return;
      // Kept in memory for 30 minutes, so "send this to my PC" can name it (devices-v1).
      rememberChatFile(file.name || "file", file);
      const kind = fileKind(file.name || "", file.type || "");
      if (kind === "pdf" || kind === "text") {
        if (kind === "pdf" && file.size > PDF_CAP) {
          pushWarning(`${file.name} is too big to read (the limit is 10 MB).`);
          return;
        }
        let attached;
        try {
          attached =
            kind === "pdf"
              ? { name: file.name, kind, data: await fileBase64(file) }
              : textFile(file.name, await file.text());
        } catch {
          pushWarning(`Couldn't open ${file.name || "that file"}.`);
          return;
        }
        const ask = prompt || "Summarise this file.";
        await sendMessage(ask, `📄 ${file.name}${prompt ? ` — ${prompt}` : ""}`, undefined, false, {
          file: attached,
        });
        return;
      }
      if (kind !== "image") {
        pushWarning(
          "I can read photos, PDFs and text files (txt, md, csv, json), but not that kind of file.",
        );
        return;
      }
      let photo;
      try {
        photo = await shrinkToJpeg(file);
      } catch {
        pushWarning(
          /hei[cf]/i.test(file.type)
            ? "I can't open HEIC photos — pick a JPEG or PNG, or a screenshot of it."
            : `Couldn't open ${file.name || "that photo"}.`,
        );
        return;
      }
      await sendMessage(
        prompt || "What's in this photo?",
        prompt ? `📷 ${prompt}` : "📷 Photo",
        photo,
      );
    },
    [sendMessage, pushWarning, busyRef],
  );

  // Quick-action buttons fire a command without echoing a user bubble. On mobile we
  // just treat it as a normal turn (the brain decides whether to act/answer).
  const sendCommand = useCallback(
    (text) => {
      void sendMessage(text);
    },
    [sendMessage],
  );

  // Picking an agent turns agent mode on (the row only shows while it's on).
  const pickAgent = useCallback(
    (id) => {
      activeAgentRef.current = id;
      setActiveAgent(id);
      if (storedRef.current.agentMode !== true) void sendConfig({ agent_mode: true });
    },
    [sendConfig, storedRef],
  );

  /** `quiet`: a switch or a remote's key on a page. It goes the same way and is journalled the
   *  same, but it isn't a turn of the conversation (forty presses of a remote would push the
   *  real one out of it), and the page says what went wrong itself. */
  const runAction = useCallback(
    async (spec, { quiet = false } = {}) => {
      if (!spec?.type || !brainRef.current) return;
      if (quiet) {
        try {
          return await brainRef.current.executeAction(spec);
        } catch (error) {
          return { ok: false, summary: publicChatError(error) };
        }
      }
      const chat = await beginChat(`Run ${spec.type}`, "Run a quick tool");
      try {
        const result = await brainRef.current.executeAction(spec, chat.request);
        await chat.finish(result.summary);
        if (!result.ok && result.summary) pushWarning(result.summary);
        return result;
      } catch (error) {
        const summary = publicChatError(error);
        await chat.finish(summary);
        pushWarning(summary);
        return { ok: false, summary };
      }
    },
    [beginChat, pushWarning, brainRef],
  );

  return {
    sendMessage,
    sendUpload,
    sendCommand,
    runAction,
    checkWorkflowTask,
    resumeWorkflowTask,
    setPcCommandMode,
    activeAgent,
    pickAgent,
    turnTimings,
    searchNext,
    setSearchNext,
  };
}
