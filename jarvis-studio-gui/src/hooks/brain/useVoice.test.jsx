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

vi.mock("../../brain/platform", () => ({
  closeAssist: vi.fn(async () => false),
  pollAssist: vi.fn(async () => ({ pressed: false, compact: false })),
}));
vi.mock("../../brain/platform/webspeech", () => ({
  webSpeechTTS: { stop: vi.fn(), speak: vi.fn(async () => {}) },
}));
vi.mock("../../brain/platform/wakeword", () => ({
  syncWakeWord: (opts) => {
    wake = opts;
  },
}));
vi.mock("./storage", () => ({ saveStored: vi.fn() }));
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
const { useVoice } = await import("./useVoice");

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
