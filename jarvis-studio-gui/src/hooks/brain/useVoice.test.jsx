/* Voice requests (2026-12-04, "chained commands hardly work"): a command cut by a pause
 * on a joiner listens on for the rest, a wake heard while busy says why, and a wake's
 * command goes out as a spoken request. The mic, the recogniser and the wake engine are
 * stand-ins; the joiner rule itself is stt.ts's own. */
import { useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mic = { done: null, noSpeechMs: undefined, starts: 0 };
let wake = null; // the options useVoice hands the wake singleton
let heard = ""; // what the recogniser writes for the next recording

const control = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("../../brain/platform", () => ({
  closeAssist: vi.fn(async () => false),
  pollAssist: vi.fn(async () => ({ pressed: false, compact: false })),
  androidPlatform: { system: { control } },
}));
vi.mock("../../brain/platform/webspeech", () => ({
  webSpeechTTS: { stop: vi.fn(), speak: vi.fn(async () => {}) },
  onSpeechTrouble: vi.fn(),
}));
// The barge-in watch (platform/bargeIn.ts, tested there): what useVoice asks of it, and
// the hand-over it gets back when the user talks over a reply.
const barge = vi.hoisted(() => ({ opts: null, starts: 0, stops: 0 }));
vi.mock("../../brain/platform/bargeIn", () => ({
  BargeInWatch: class {
    constructor(opts) {
      barge.opts = opts;
    }
    async start() {
      barge.starts += 1;
      return true;
    }
    stop() {
      barge.stops += 1;
    }
  },
}));
vi.mock("../../brain/platform/wakeword", async (actual) => ({
  ...(await actual()),
  syncWakeWord: (opts) => {
    wake = opts;
  },
}));
const saveStored = vi.hoisted(() => vi.fn());
vi.mock("./storage", () => ({ saveStored }));
vi.mock("../../brain/platform/stt", async (actual) => ({
  ...(await actual()),
  transcribe: vi.fn(async () => heard),
  MicRecorder: class {
    async start() {
      mic.starts += 1;
    }
    onSpeechEnd(done, noSpeechMs) {
      mic.done = done;
      mic.noSpeechMs = noSpeechMs;
    }
    async stop() {
      return new Blob(["audio"]);
    }
  },
}));

const { transcribe } = await import("../../brain/platform/stt");
const { webSpeechTTS } = await import("../../brain/platform/webspeech");
const { useSpeech, useVoice, NOT_HEARD } = await import("./useVoice");

let voice;
let props;
let renderer;
let sent; // each request: its text, and the marks that make it `spoken`
function App(input) {
  const value = useVoice(input);
  useEffect(() => {
    voice = value;
  });
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("document", new EventTarget()); // never "visible": no assistant polling
  Object.assign(mic, { done: null, noSpeechMs: undefined, starts: 0 });
  Object.assign(barge, { starts: 0, stops: 0 });
  heard = "";
  sent = [];
  const voiceMarksRef = { current: null };
  props = {
    stored: { groqKey: "gsk_test" },
    setStored: vi.fn(),
    secretsReady: true,
    setStatus: vi.fn(),
    busyRef: { current: false },
    brainRef: { current: {} },
    listeningRef: { current: false },
    listenStartingRef: { current: false },
    voiceMarksRef,
    wakeCaptureRef: { current: false },
    // useChatTurns reads (and clears) the marks as the request goes out.
    sendMessage: vi.fn(async (text) => {
      sent.push({ text, marks: voiceMarksRef.current });
    }),
    pushWarning: vi.fn(),
    warmUp: vi.fn(),
    speak: vi.fn(async () => {}),
  };
  await act(async () => {
    renderer = create(<App {...props} />);
  });
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  vi.unstubAllGlobals();
  vi.mocked(transcribe).mockClear();
});

describe("cancelling what was said", () => {
  it("never sends a recording that was stopped while it was being written out", async () => {
    await act(async () => voice.triggerListen());
    let written;
    vi.mocked(transcribe).mockImplementationOnce(() => new Promise((done) => (written = done)));
    await act(async () => voice.triggerListen()); // the second tap: written out now
    await act(async () => voice.cancelListen()); // Stop
    expect(props.setStatus).toHaveBeenLastCalledWith("idle");
    await act(async () => written("send Papa a message"));
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.pushWarning).not.toHaveBeenCalled();
    // The next one goes as usual.
    heard = "what time is it";
    await act(async () => voice.triggerListen());
    await act(async () => voice.triggerListen());
    expect(sent.map((s) => s.text)).toEqual(["what time is it"]);
  });

  it("opens no second microphone while “Hey Jarvis” records the command", async () => {
    await act(async () => wake.onStatus("listening"));
    expect(voice.wakeRecording).toBe(true);
    await act(async () => voice.triggerListen());
    expect(mic.starts).toBe(0);
    await act(async () => wake.onStatus("idle"));
    expect(voice.wakeRecording).toBe(false);
  });
});

/** "Hey Jarvis, <text>" as the wake listener hands it over. */
async function wakeSays(text) {
  await act(async () => wake.onCommand(text, { heardAt: 1, transcribedAt: 2 }));
}
/** The open mic hears the speaker stop (or, `heard: false`, nothing said). */
async function speakerStops(end = { heard: true, silenceMs: 1400 }) {
  await act(async () => mic.done(end));
}

describe("a spoken chain cut by a pause", () => {
  it("listens on after a wake command that stops on a joiner, and sends both parts as one", async () => {
    await wakeSays("turn on the torch and...");
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.listeningRef.current).toBe(true);
    expect(mic.noSpeechMs).toBe(4000);

    heard = "set an alarm for 7.";
    await speakerStops({ heard: true, silenceMs: 2000 });
    expect(sent).toEqual([
      {
        text: "turn on the torch and set an alarm for 7.",
        marks: expect.objectContaining({ silenceMs: 2000 }),
      },
    ]);
  });

  it("sends the first part alone when nothing more is said, without asking the recogniser", async () => {
    await wakeSays("turn on the torch and...");
    await speakerStops({ heard: false, silenceMs: 4000 });
    expect(transcribe).not.toHaveBeenCalled();
    expect(sent.map((s) => s.text)).toEqual(["turn on the torch"]);
  });

  it("does the same for tap-to-talk when the pause ended it", async () => {
    await act(async () => voice.triggerListen());
    heard = "Turn on the torch, then";
    await speakerStops();
    expect(props.sendMessage).not.toHaveBeenCalled();
    heard = "set an alarm for 7";
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["Turn on the torch, then set an alarm for 7"]);
  });

  it("takes a second tap as the user's own end", async () => {
    await act(async () => voice.triggerListen());
    heard = "Turn on the torch and";
    await act(async () => voice.triggerListen()); // the second tap: send now
    expect(mic.starts).toBe(1);
    expect(sent.map((s) => s.text)).toEqual(["Turn on the torch and"]);
  });
});

describe("Hey Jarvis", () => {
  it("sends a whole command at once, as a spoken request", async () => {
    await wakeSays("open YouTube.");
    expect(sent).toEqual([{ text: "open YouTube.", marks: { heardAt: 1, transcribedAt: 2 } }]);
  });

  /** A wake heard while busy: may it go ahead? */
  async function wakeWhileBusy() {
    vi.useFakeTimers();
    props.busyRef.current = true;
    let free;
    await act(async () => {
      const answer = wake.onBusy();
      await vi.advanceTimersByTimeAsync(300);
      free = await answer;
    });
    vi.useRealTimers();
    return free;
  }

  it("goes ahead over a turn still working: sendMessage runs it alongside or says why", async () => {
    expect(await wakeWhileBusy()).toBe(true);
    expect(props.pushWarning).not.toHaveBeenCalled();
    // While its command is recorded the working turn holds its reply, then thinks on.
    await act(async () => wake.onStatus("listening"));
    expect(props.wakeCaptureRef.current).toBe(true);
    await act(async () => wake.onStatus("idle"));
    expect(props.wakeCaptureRef.current).toBe(false);
    const restore = props.setStatus.mock.calls.at(-1)[0];
    expect(restore("listening")).toBe("thinking");
    props.busyRef.current = false;
    expect(restore("listening")).toBe("idle");
    expect(restore("speaking")).toBe("speaking");
  });

  it("cuts a reply being read out short and goes ahead, as the assistant button does", async () => {
    // The turn ends once its spoken reply does.
    vi.mocked(webSpeechTTS.stop).mockImplementationOnce(() => {
      props.busyRef.current = false;
    });
    expect(await wakeWhileBusy()).toBe(true);
    expect(props.pushWarning).not.toHaveBeenCalled();
  });

  it("is ignored while the tap-to-talk mic is open: that is already recording it", async () => {
    props.listeningRef.current = true;
    let free;
    await act(async () => {
      free = await wake.onBusy();
    });
    expect(free).toBe(false);
    expect(props.pushWarning).not.toHaveBeenCalled();
  });
});

describe("when the mic hears nothing, or can't open", () => {
  it("says it didn't catch that, and sends nothing", async () => {
    await act(async () => voice.triggerListen());
    heard = "";
    await speakerStops({ heard: false, silenceMs: 8000 });
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.pushWarning).toHaveBeenCalledWith(NOT_HEARD);
    expect(props.speak).toHaveBeenCalledWith(NOT_HEARD);
  });

  it("doesn't add it on top of a failed transcription, which already said why", async () => {
    vi.mocked(transcribe).mockRejectedValueOnce(
      new Error("Network request to api.groq.com failed"),
    );
    await act(async () => voice.triggerListen());
    await speakerStops();
    expect(props.pushWarning).toHaveBeenCalledTimes(1);
    expect(props.pushWarning.mock.calls[0][0]).toMatch(/^Transcription failed: I couldn't reach/);
    expect(props.speak).not.toHaveBeenCalled();
  });

  it("opens the mic when 'Hey Jarvis' came with no command", async () => {
    await act(async () => wake.onWakeOnly());
    expect(mic.starts).toBe(1);
    expect(props.listeningRef.current).toBe(true);
  });

  it("says so when a wake listened on and no command came", async () => {
    await act(async () => wake.onNotHeard());
    expect(props.pushWarning).toHaveBeenCalledWith(NOT_HEARD);
    expect(props.speak).toHaveBeenCalledWith(NOT_HEARD);
  });

  it("keeps listening when all it hears is 'Hey Jarvis' again, and sends only the command", async () => {
    await act(async () => wake.onWakeOnly());
    heard = "Hello Jarvis!";
    await speakerStops();
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.listeningRef.current).toBe(true);
    expect(mic.starts).toBe(2);
    heard = "Hey Jarvis, what's the time?";
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["what's the time?"]);
  });

  it("answers 'Hello Jarvis' when the mic was tapped for it", async () => {
    await act(async () => voice.triggerListen());
    heard = "Hello Jarvis!";
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["Hello Jarvis!"]);
  });

  it("offers Android's permission page when the microphone is refused", async () => {
    await act(async () => wake.onMicDenied());
    const [text, action] = props.pushWarning.mock.calls[0];
    expect(text).toMatch(/needs the microphone/);
    expect(action.label).toBe("Open permissions");
    action.run();
    expect(control).toHaveBeenCalledWith("app_permissions");
  });
});

describe("mute", () => {
  function Speech(input) {
    const value = useSpeech(input);
    useEffect(() => {
      voice = value;
    });
    return null;
  }

  it("is kept with the stored config, so it survives a restart", async () => {
    let stored = { groqKey: "gsk_test" };
    const setStored = vi.fn((update) => {
      stored = update(stored);
    });
    const base = {
      setStatus: vi.fn(),
      busyRef: { current: false },
      listeningRef: { current: false },
      listenStartingRef: { current: false },
      setStored,
    };
    let view;
    await act(async () => {
      view = create(<Speech {...base} stored={stored} />);
    });
    expect(voice.muted).toBe(false);
    await act(async () => voice.setMute(true));
    expect(stored.muted).toBe(true);
    expect(saveStored).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true }));
    await act(async () => view.unmount());
    // The next launch starts muted.
    await act(async () => {
      view = create(<Speech {...base} stored={stored} />);
    });
    expect(voice.muted).toBe(true);
    expect(voice.mutedRef.current).toBe(true);
    await act(async () => view.unmount());
  });
});

describe("a spoken okay", () => {
  /** "Shall I send it?", read out: what the mic then hears in the follow-up window. */
  async function answerIs(text, end) {
    document.visibilityState = "visible";
    Object.assign(props, { handsFree: { bargeIn: false, followUp: true, followUpMs: 5000 } });
    await act(async () => renderer.update(<App {...props} />));
    await act(async () => voice.triggerListen());
    heard = "message Papa I'm late";
    await speakerStops();
    await act(async () => props.sendMessage.mock.calls.at(-1)[4].onReplySpoken());
    sent.length = 0;
    heard = text;
    await speakerStops(end);
    return sent.map((s) => s.text);
  }

  it("answers a question in the follow-up window", async () => {
    expect(await answerIs("Okay.")).toEqual(["Okay."]);
  });

  it("is still dropped when nothing was said, as the recogniser's other inventions are", async () => {
    expect(await answerIs("Okay.", { heard: false, silenceMs: 5000 })).toEqual([]);
    expect(await answerIs("Thank you.")).toEqual([]);
  });

  it("tap-to-talk takes it when someone spoke, not when the room was quiet", async () => {
    heard = "okay";
    await act(async () => voice.triggerListen());
    await speakerStops({ heard: false, silenceMs: 8000 });
    expect(sent).toEqual([]);
    await act(async () => voice.triggerListen());
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["okay"]);
  });

  it("isn't the rest of a chain", async () => {
    await wakeSays("turn on the torch and");
    heard = "Okay.";
    await speakerStops();
    expect(sent.map((s) => s.text)).toEqual(["turn on the torch"]);
  });
});

describe("hands-free with earbuds", () => {
  /** Re-render with `change` on top of the current props. */
  async function rerender(change) {
    Object.assign(props, change);
    await act(async () => renderer.update(<App {...props} />));
  }
  const EARBUDS = { bargeIn: true, followUp: true, followUpMs: 8000 };
  /** The recording the barge-in watch hands over: still running, with the words so far. */
  function cutInRecording() {
    return {
      done: null,
      history: null,
      onSpeechEnd(done, _noSpeechMs, history) {
        this.done = done;
        this.history = history;
      },
      stop: vi.fn(async () => new Blob(["audio"])),
      cancel: vi.fn(),
    };
  }

  it("listens over a reply only on a route that allows it, while it's read on screen", async () => {
    await rerender({ status: "speaking", handsFree: { ...EARBUDS, bargeIn: false } });
    await rerender({ handsFree: EARBUDS }); // hidden: a WebView in the background can't record
    expect(barge.starts).toBe(0);
    document.visibilityState = "visible";
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(barge.starts).toBe(1);
    let stops = barge.stops;
    document.visibilityState = "hidden"; // left the screen mid-reply
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(barge.stops).toBe(stops + 1);
    document.visibilityState = "visible";
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(barge.starts).toBe(2);
    stops = barge.stops;
    await rerender({ status: "idle" });
    expect(barge.stops).toBe(stops + 1);
  });

  it("stops the reply, and what the user started saying goes out as the next request", async () => {
    props.busyRef.current = true; // the turn reading the reply
    vi.mocked(webSpeechTTS.stop).mockImplementationOnce(() => {
      props.busyRef.current = false;
    });
    const recording = cutInRecording();
    const levels = [0.002, 0.002, 0.2, 0.2, 0.2];
    await act(async () => barge.opts.onBargeIn(recording, levels));
    expect(webSpeechTTS.stop).toHaveBeenCalled();
    expect(props.setStatus).toHaveBeenCalledWith("listening");
    expect(props.listeningRef.current).toBe(true);
    expect(recording.history).toEqual(levels); // the room is known from the first tick
    expect(mic.starts).toBe(0); // no second mic: the barge-in's recording carries on

    heard = "actually, make it eight";
    await act(async () => recording.done({ heard: true, silenceMs: 1400 }));
    expect(recording.stop).toHaveBeenCalled();
    expect(sent).toEqual([
      { text: "actually, make it eight", marks: expect.objectContaining({ cutIn: true }) },
    ]);
  });

  it("drops the recording when a tap or a wake command is already recording", async () => {
    vi.mocked(webSpeechTTS.stop).mockClear();
    for (const ref of ["listeningRef", "wakeCaptureRef"]) {
      props[ref].current = true;
      const recording = cutInRecording();
      await act(async () => barge.opts.onBargeIn(recording, [0.2]));
      expect(recording.cancel).toHaveBeenCalled();
      expect(recording.done).toBeNull();
      props[ref].current = false;
    }
    expect(webSpeechTTS.stop).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
  });

  it("drops it when the reply can't be stopped in time", async () => {
    vi.useFakeTimers();
    props.busyRef.current = true;
    const recording = cutInRecording();
    await act(async () => {
      const taking = barge.opts.onBargeIn(recording, [0.2]);
      await vi.advanceTimersByTimeAsync(2000);
      await taking;
    });
    vi.useRealTimers();
    expect(recording.cancel).toHaveBeenCalled();
    expect(props.listeningRef.current).toBe(false);
    expect(props.listenStartingRef.current).toBe(false);
  });

  /** A spoken request answered and read out to the end: does the mic open again? */
  async function replyReadOut() {
    document.visibilityState = "visible";
    await act(async () => voice.triggerListen());
    heard = "what's the weather";
    await speakerStops();
    const { onReplySpoken } = props.sendMessage.mock.calls.at(-1)[4];
    const before = mic.starts;
    await act(async () => onReplySpoken());
    return mic.starts > before;
  }

  it("keeps the mic open longer after a reply, without conversation mode", async () => {
    await rerender({ handsFree: EARBUDS });
    expect(await replyReadOut()).toBe(true);
    expect(mic.noSpeechMs).toBe(8000);
  });

  it("leaves the follow-up to conversation mode on the loudspeaker", async () => {
    await rerender({ handsFree: { bargeIn: false, followUp: false, followUpMs: 5000 } });
    expect(await replyReadOut()).toBe(false);
  });
});
