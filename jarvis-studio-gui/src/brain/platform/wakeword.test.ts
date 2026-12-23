/**
 * Wake word: stuck-listener recovery, and the one-clip command flow.
 *
 * Recovery was prompted by "after a timer is set, JARVIS stopped responding to Hey
 * Jarvis." The obvious mechanism (the Clock intent stealing foreground, so the microphone
 * foreground-service resume is refused) was measured on-device and RULED OUT —
 * EXTRA_SKIP_UI keeps JARVIS topResumedActivity and polling never pauses. The trigger is
 * still unidentified, so these tests pin the property that makes the symptom survivable
 * whatever causes it: the listener must never stay wedged.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
const net = vi.hoisted(() => ({ offline: false }));
vi.mock("../tools/httpClient", () => ({
  inTauri: () => true,
  platformFetch: () => fetch,
  isOffline: () => net.offline,
}));
vi.mock("./stt", () => ({
  transcribe: vi.fn(async () => "set a timer"),
  isNoiseTranscript: (t: string) => /^thank you\.?$/i.test(t),
  sttErrorText: (e: Error) => e.message,
}));

import {
  commandAfterWake,
  withoutRepeatedWake,
  heardWakePhrase,
  normalizeWakeSensitivity,
  setWakeSensitivity,
  WakeWordListener,
  WAKE_OFFLINE,
} from "./wakeword";

/** Drive the listener's private poll loop deterministically. */
function pollOf(l: WakeWordListener): () => Promise<void> {
  return (l as unknown as { poll: () => Promise<void> }).poll.bind(l);
}
function setHandling(l: WakeWordListener, on: boolean, since: number): void {
  const priv = l as unknown as { handling: boolean; handlingSince: number };
  priv.handling = on;
  priv.handlingSince = since;
}

function makeListener() {
  const onError = vi.fn();
  const l = new WakeWordListener({
    isBusy: () => false,
    onCommand: vi.fn(),
    onError,
  });
  (l as unknown as { on: boolean }).on = true;
  return { l, onError };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ seq: 0, listening: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("stuck-listener recovery", () => {
  it("frees a listener wedged mid-command and restarts the engine", async () => {
    // The failure this guards: `handling` set, then something never returns. Before
    // the fix, poll() early-returned on it forever and the engine was never restarted.
    const { l, onError } = makeListener();
    setHandling(l, true, Date.now() - 60_000); // wedged for longer than a whole cycle
    await pollOf(l)();

    expect((l as unknown as { handling: boolean }).handling).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|start_wake_word");
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/stuck/i));
  });

  it("leaves a normally-running command alone", async () => {
    const { l, onError } = makeListener();
    setHandling(l, true, Date.now() - 1_000); // mid-command, perfectly healthy
    await pollOf(l)();

    expect((l as unknown as { handling: boolean }).handling).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|start_wake_word");
    expect(onError).not.toHaveBeenCalled();
  });

  it("stops waiting for a clip the bridge never delivers", async () => {
    vi.useFakeTimers();
    invokeMock.mockImplementation(() => new Promise(() => {})); // every reply dropped
    const { l } = makeListener();
    const fetchClip = (l as unknown as { fetchClip: () => Promise<unknown> }).fetchClip.bind(l);
    const pending = fetchClip();
    // Past CLIP_WAIT_MS (19 s) plus the last poll's own 3 s bound.
    await vi.advanceTimersByTimeAsync(25_000);
    await expect(pending).resolves.toBeUndefined();
  });
});

describe("a refused microphone", () => {
  const REFUSED = {
    ok: false,
    summary: "Microphone permission required. Please grant it and try again.",
  };

  it("asks once, says so once, and only looks (never asks) until it's granted", async () => {
    vi.useFakeTimers();
    let granted = false;
    let listening = false;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "plugin:phone|start_wake_word") {
        listening = granted;
        return granted ? { ok: true } : REFUSED;
      }
      if (cmd === "plugin:phone|health_status") return { permissions: { microphone: granted } };
      return { seq: 0, listening };
    });
    const onMicDenied = vi.fn();
    const onFatal = vi.fn();
    const l = new WakeWordListener({
      isBusy: () => false,
      onCommand: vi.fn(),
      onMicDenied,
      onFatal,
    });
    const starts = () =>
      invokeMock.mock.calls.filter((c) => c[0] === "plugin:phone|start_wake_word").length;
    l.start();
    await vi.advanceTimersByTimeAsync(10_000); // ~70 polls with the engine down
    expect(starts()).toBe(1);
    expect(onMicDenied).toHaveBeenCalledOnce();
    expect(onFatal).not.toHaveBeenCalled(); // already said why
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|health_status");

    granted = true; // allowed in Android's settings
    await vi.advanceTimersByTimeAsync(2_500);
    expect(starts()).toBe(2);
    l.stop();
  });
});

describe("commandAfterWake", () => {
  it("is what follows the last 'Hey Jarvis' — talk before it in the pre-roll is dropped", () => {
    expect(commandAfterWake("Hey Jarvis, open YouTube.")).toBe("open YouTube.");
    expect(commandAfterWake("so anyway. Hey Jarvis what's the time")).toBe("what's the time");
    expect(commandAfterWake("Hey Jarvis. Hey Jarvis, pause")).toBe("pause");
    expect(commandAfterWake("Hey Jarvis.")).toBe("");
    expect(commandAfterWake("हे जार्विस, टॉर्च ऑन करो")).toBe("टॉर्च ऑन करो");
  });

  it("is null when the clip has no wake phrase — a false wake", () => {
    expect(commandAfterWake("you know how it got one task down to 8 seconds")).toBeNull();
    expect(commandAfterWake("my Jarvis app is fast")).toBeNull();
    expect(commandAfterWake("Jarvis is the app I'm building")).toBeNull();
    expect(commandAfterWake("Jarvis can send messages")).toBeNull();
    expect(commandAfterWake("Travis is on the phone")).toBeNull();
  });
});

describe("withoutRepeatedWake", () => {
  it("drops the wake phrase said again at the start, and nothing else", () => {
    expect(withoutRepeatedWake("Hello Jarvis!")).toBe("");
    expect(withoutRepeatedWake("Hey Jarvis. Hey Jarvis, what's the time?")).toBe(
      "what's the time?",
    );
    expect(withoutRepeatedWake("text Papa hey Jarvis works")).toBe("text Papa hey Jarvis works");
    expect(withoutRepeatedWake("Jarvis is great")).toBe("Jarvis is great");
  });
});

describe("wake sensitivity settings", () => {
  it.each([
    [undefined, 60],
    [NaN, 60],
    [Infinity, 60],
    [-5, 0],
    [110, 100],
    [42.6, 43],
  ])("normalizes %s to %s", (input, expected) => {
    expect(normalizeWakeSensitivity(input)).toBe(expected);
  });

  it("waits for the native result and passes a bounded integer", async () => {
    invokeMock.mockResolvedValue({ ok: true, summary: "Saved" });
    await setWakeSensitivity(105);
    expect(invokeMock).toHaveBeenCalledWith("plugin:phone|set_wake_sensitivity", { level: 100 });
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|start_wake_word");
  });

  it("reports a native refusal instead of claiming the value was saved", async () => {
    invokeMock.mockResolvedValue({ ok: false, summary: "Storage unavailable" });
    await expect(setWakeSensitivity(60)).rejects.toThrow("Storage unavailable");
    invokeMock.mockRejectedValue(new Error("Bridge unavailable"));
    await expect(setWakeSensitivity(60)).rejects.toThrow("Bridge unavailable");
  });
});

describe("heardWakePhrase", () => {
  it("accepts how Whisper writes a spoken 'Hey Jarvis'", () => {
    for (const t of [
      "Hey Jarvis.",
      "Hey, Jarvis!",
      "hey jarvis what's the time",
      "Hi Jarvis",
      "Okay, Jarvis",
      "Hey Jervis",
      "Hey Javis",
      "Hey Travis",
      "so anyway. Hey JARVIS",
      // Live 2026-09-27, a spoken "Hey Jarvis" came back as these:
      "Kay Jarvis.",
      "A. Jarvis",
      // With Languages I speak not English-only, Whisper may write a Hindi clip in
      // Devanagari.
      "हे जार्विस, टॉर्च ऑन करो",
      "है जारविस",
    ]) {
      expect(heardWakePhrase(t), t).toBe(true);
    }
  });

  it("rejects conversation, including talk ABOUT Jarvis", () => {
    // The 2026-09-26 false wake came while the user was describing JARVIS to someone.
    for (const t of [
      "",
      "Thank you.",
      "my Jarvis app got one task down to 8 seconds",
      "Jarvis is the app I'm building",
      "you know how it got faster",
      "the harvest is late",
      "it's a Jarvis clone",
      "Jarvis.",
      "जार्विस ऐप",
    ]) {
      expect(heardWakePhrase(t), t).toBe(false);
    }
  });
});

describe("the one-clip command", () => {
  const WAV = btoa("RIFF....WAVEfmt "); // any bytes: the recogniser is mocked
  type OnWake = (clip?: { wav: string; speech: boolean }) => Promise<void>;

  function listen(heard: string | Error, busy?: { onBusy: () => Promise<boolean> }) {
    const onCommand = vi.fn();
    const onError = vi.fn();
    const onWakeOnly = vi.fn();
    const transcribe = vi.fn(async (_b: Blob, _o?: { wake?: boolean }) => {
      if (heard instanceof Error) throw heard;
      return heard;
    });
    const l = new WakeWordListener({
      isBusy: () => Boolean(busy),
      onBusy: busy?.onBusy,
      onCommand,
      onError,
      onWakeOnly,
      transcribe,
    });
    (l as unknown as { on: boolean }).on = true;
    const onWake = (l as unknown as { onWake: OnWake }).onWake.bind(l);
    return { l, onWake, onCommand, onError, onWakeOnly, transcribe };
  }
  const whenHeard = { heardAt: expect.any(Number), transcribedAt: expect.any(Number) };

  async function run(onWake: OnWake, clip?: { wav: string; speech: boolean }) {
    vi.useFakeTimers();
    const done = onWake(clip);
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
  }

  it("keeps a one-breath command whole, from one transcription", async () => {
    const { onWake, onCommand, transcribe } = listen("Hey Jarvis, open YouTube.");
    await run(onWake, { wav: WAV, speech: true });
    // With when it was heard: that also marks the request as said aloud (useVoice).
    expect(onCommand).toHaveBeenCalledWith("open YouTube.", whenHeard);
    expect(transcribe).toHaveBeenCalledTimes(1);
    // The hint is the name alone: the command prompt names "Hey JARVIS", and Whisper can
    // echo its prompt on noise — which would pass every false wake.
    const [blob, o] = transcribe.mock.calls[0]!;
    expect(o).toEqual({ wake: true });
    expect(blob.type).toBe("audio/wav");
  });

  it("throws away a command that was cancelled while it was recorded or written out", async () => {
    for (const cancelAt of ["recording", "writing"]) {
      const { l, onWake, onCommand, onError, onWakeOnly, transcribe } =
        listen("Hey Jarvis, call Papa.");
      let clip: (c: { wav: string; speech: boolean }) => void = () => {};
      vi.spyOn(l as unknown as { fetchClip: () => Promise<unknown> }, "fetchClip").mockReturnValue(
        new Promise((done) => (clip = done)),
      );
      if (cancelAt === "writing")
        transcribe.mockImplementationOnce(async () => {
          l.cancelCommand();
          return "Hey Jarvis, call Papa.";
        });
      vi.useFakeTimers();
      const done = onWake();
      await vi.advanceTimersByTimeAsync(10);
      if (cancelAt === "recording") l.cancelCommand();
      clip({ wav: WAV, speech: true });
      await vi.advanceTimersByTimeAsync(5_000);
      await done;
      expect(transcribe).toHaveBeenCalledTimes(cancelAt === "writing" ? 1 : 0);
      expect(onCommand).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(onWakeOnly).not.toHaveBeenCalled();
    }
  });

  it("drops a wake whose clip was conversation", async () => {
    const { onWake, onCommand } = listen("you know how it got one task down to 8 seconds");
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("never sends a clip with nothing said after the wake to the recogniser", async () => {
    const { onWake, onCommand, transcribe } = listen("Hey Jarvis.");
    await run(onWake, { wav: WAV, speech: false });
    expect(transcribe).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("drops a wake followed only by a silence hallucination", async () => {
    const { onWake, onCommand } = listen("Hey Jarvis. Thank you.");
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("opens the mic for the command after 'Hey Jarvis' and a pause, instead of dropping it", async () => {
    // Nothing said after the wake: no transcription, but the mic opens.
    const quiet = listen("Hey Jarvis.");
    await run(quiet.onWake, { wav: WAV, speech: false });
    expect(quiet.transcribe).not.toHaveBeenCalled();
    expect(quiet.onWakeOnly).toHaveBeenCalledOnce();
    // Heard, and only the wake phrase in it: the same.
    const named = listen("Hey Jarvis.");
    await run(named.onWake, { wav: WAV, speech: true });
    expect(named.onCommand).not.toHaveBeenCalled();
    expect(named.onWakeOnly).toHaveBeenCalledOnce();
    // Conversation that only sounded like it is still no wake at all.
    const chat = listen("you know how it got faster");
    await run(chat.onWake, { wav: WAV, speech: true });
    expect(chat.onWakeOnly).not.toHaveBeenCalled();
  });

  /** The engine records on after a bare wake: its clips, and what the recogniser hears. */
  function listenOn(texts: string[], speech = true) {
    let asked = 0;
    let given = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "plugin:phone|wake_listen_on") return { ok: Boolean(++asked) };
      if (cmd === "plugin:phone|poll_wake_word")
        return given < asked
          ? { seq: 1 + ++given, listening: true, preRoll: WAV, speech }
          : { seq: 1, listening: true };
      return undefined;
    });
    const onCommand = vi.fn();
    const onWakeOnly = vi.fn();
    const onNotHeard = vi.fn();
    const shown: string[] = [];
    const l = new WakeWordListener({
      isBusy: () => false,
      onCommand,
      onWakeOnly,
      onNotHeard,
      onStatus: (s) => shown.push(s),
      transcribe: async () => texts.shift() ?? "",
    });
    const priv = l as unknown as { on: boolean; lastSeq: number; onWake: OnWake };
    priv.on = true;
    priv.lastSeq = 1;
    return {
      priv,
      onWake: priv.onWake.bind(l),
      onCommand,
      onWakeOnly,
      onNotHeard,
      shown,
      asks: () => asked,
    };
  }

  it("listens on, on the same mic, when 'Hey Jarvis' comes again and then the command", async () => {
    // Live 2026-12-23: the second "Hey Jarvis" was dropped as busy, and nothing was heard.
    const h = listenOn(["Hey Jarvis.", "Hey Jarvis!", "Hey Jarvis, what's the time?"]);
    await run(h.onWake, { wav: WAV, speech: true });
    expect(h.onCommand).toHaveBeenCalledExactlyOnceWith("what's the time?", whenHeard);
    expect(h.asks()).toBe(2);
    expect(h.onWakeOnly).not.toHaveBeenCalled();
    expect(h.onNotHeard).not.toHaveBeenCalled();
    // The wake counted meanwhile is this same request, not a new one.
    expect(h.priv.lastSeq).toBe(3);
    // And on the screen it never stopped listening and started again.
    expect(h.shown).toEqual(["listening", "idle"]);
  });

  it("says it heard nothing when no command follows, and doesn't listen for ever", async () => {
    const quiet = listenOn(["Hey Jarvis."], false);
    await run(quiet.onWake, { wav: WAV, speech: true });
    expect(quiet.onNotHeard).toHaveBeenCalledOnce();
    const again = listenOn(Array(9).fill("Hey Jarvis."));
    await run(again.onWake, { wav: WAV, speech: true });
    expect(again.asks()).toBe(3);
    expect(again.onNotHeard).toHaveBeenCalledOnce();
    expect(again.onCommand).not.toHaveBeenCalled();
  });

  it("offline, says so once per spell instead of failing a transcription every wake", async () => {
    net.offline = true;
    try {
      const { onWake, onError, transcribe, onWakeOnly } = listen("Hey Jarvis, open YouTube.");
      await run(onWake, { wav: WAV, speech: true });
      await run(onWake, { wav: WAV, speech: true });
      expect(transcribe).not.toHaveBeenCalled();
      expect(onWakeOnly).not.toHaveBeenCalled();
      expect(onError.mock.calls).toEqual([[WAKE_OFFLINE]]);
      // Back online, then offline again: a new spell, said again.
      net.offline = false;
      await run(onWake, { wav: WAV, speech: true });
      net.offline = true;
      await run(onWake, { wav: WAV, speech: true });
      expect(onError.mock.calls).toEqual([[WAKE_OFFLINE], [WAKE_OFFLINE]]);
    } finally {
      net.offline = false;
    }
  });

  it("reports a failed transcription instead of acting on a guess", async () => {
    const { onWake, onCommand, onError } = listen(new Error("Groq STT 503"));
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/503/));
  });

  it("polls for the clip when the detection's reply didn't carry it", async () => {
    // The usual case: the command is still being spoken when the detection is reported.
    let polls = 0;
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "plugin:phone|poll_wake_word"
        ? ++polls < 4
          ? { seq: 1, listening: true }
          : { seq: 1, listening: true, preRoll: WAV, speech: true }
        : undefined,
    );
    const { onWake, onCommand } = listen("Hey Jarvis set a timer for five minutes");
    await run(onWake, undefined);
    expect(polls).toBe(4);
    expect(onCommand).toHaveBeenCalledWith("set a timer for five minutes", whenHeard);
  });

  it("says why when it is busy, and never queues the command", async () => {
    // Native had beeped and buzzed, then nothing (2026-12-04).
    const onBusy = vi.fn(async () => false);
    const { onWake, onCommand, transcribe } = listen("Hey Jarvis, open YouTube.", { onBusy });
    await run(onWake, { wav: WAV, speech: true });
    expect(onBusy).toHaveBeenCalledTimes(1);
    expect(transcribe).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("goes ahead when being busy was only a reply being read out, now cut short", async () => {
    const onBusy = vi.fn(async () => true);
    const { onWake, onCommand } = listen("Hey Jarvis, stop the music.", { onBusy });
    await run(onWake, { wav: WAV, speech: true });
    expect(onCommand).toHaveBeenCalledWith("stop the music.", whenHeard);
  });

  it("never stops the engine to take the microphone", async () => {
    const { onWake } = listen("Hey Jarvis, open YouTube.");
    await run(onWake, { wav: WAV, speech: true });
    expect(invokeMock).not.toHaveBeenCalledWith("plugin:phone|stop_wake_word");
  });
});

describe("polling", () => {
  it("keeps one poll in flight, so the reply carrying the wake audio can't be overtaken", async () => {
    // Live 2026-09-27: two polls 114 ms apart; the second, tiny reply beat the ~130 KB one
    // that carried the audio, and the wake went through unchecked.
    const { l } = makeListener();
    let answer!: (v: unknown) => void;
    invokeMock.mockImplementation(() => new Promise((r) => (answer = r)));
    const first = pollOf(l)();
    await pollOf(l)(); // fires while the first is still waiting
    expect(invokeMock).toHaveBeenCalledTimes(1);

    const onWake = vi
      .spyOn(l as unknown as { onWake: (p?: string) => Promise<void> }, "onWake")
      .mockResolvedValue(undefined);
    (l as unknown as { lastSeq: number }).lastSeq = 4;
    answer({ seq: 5, listening: true, preRoll: "UklGRg==" });
    await first;
    expect(onWake).toHaveBeenCalledWith({ wav: "UklGRg==", speech: true });
  });

  it("gives up on a poll the bridge never answered", async () => {
    vi.useFakeTimers();
    const { l } = makeListener();
    invokeMock.mockImplementation(() => new Promise(() => {})); // dropped reply
    void pollOf(l)();
    await vi.advanceTimersByTimeAsync(3_100);
    void pollOf(l)();
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
});
