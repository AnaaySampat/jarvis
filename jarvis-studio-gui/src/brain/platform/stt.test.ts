import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endsOnJoiner,
  isNoiseTranscript,
  joinChain,
  MicRecorder,
  speechEnd,
  speechOptions,
  sttErrorText,
  transcribe,
} from "./stt";

describe("speechEnd", () => {
  const room = (n: number) => Array<number>(n).fill(0.004);
  const talk = (n: number) => Array.from({ length: n }, (_, i) => (i % 4 === 3 ? 0.03 : 0.08));
  /** The tick it first says "done" on, fed one tick at a time as the recorder does. */
  const endsAt = (levels: number[], noSpeechTicks?: number) =>
    levels.findIndex((_, i) => speechEnd(levels.slice(0, i + 1), noSpeechTicks) !== null);
  /** How it ended, once it has. */
  const endOf = (levels: number[], noSpeechTicks?: number) =>
    speechEnd(levels.slice(0, endsAt(levels, noSpeechTicks) + 1), noSpeechTicks);

  it("ends 1.4 s after the speaker stops, not before", () => {
    const levels = [...room(5), ...talk(20), ...room(30)];
    expect(endsAt(levels)).toBe(5 + 20 - 1 + 14);
    expect(endOf(levels)).toEqual({ heard: true, silenceMs: 1400 });
  });
  it("hears a command that starts the instant the mic opens", () => {
    const at = endsAt([...talk(20), ...room(30)]);
    expect(at).toBeGreaterThanOrEqual(20 + 11);
    expect(at).toBeLessThanOrEqual(20 + 14);
  });
  it("waits through a short pause", () => {
    const first = [...room(5), ...talk(10), ...room(10), ...talk(10)];
    expect(endsAt([...first, ...room(30)])).toBeGreaterThan(first.length);
  });
  it("lets a first pause of 1.2 s go by, and waits 2 s once the speaker went on", () => {
    // "turn on the torch … and set an alarm" (2026-12-04): the 1.4 s window plus a word's
    // fade was borderline, and one cut pause ran half the chain.
    const levels = [...room(5), ...talk(10), ...room(12), ...talk(10), ...room(30)];
    expect(endsAt(levels)).toBe(5 + 10 + 12 + 10 - 1 + 20);
    expect(endOf(levels)).toEqual({ heard: true, silenceMs: 2000 });
  });
  it("after a resume, 1.2 s and 1.8 s pauses between the parts of a chain go by", () => {
    const parts = [
      ...room(5),
      ...talk(10),
      ...room(6), // a 600 ms breath, then the speaker goes on: a resume
      ...talk(10),
      ...room(12), // 1.2 s
      ...talk(10),
      ...room(18), // 1.8 s
      ...talk(10),
    ];
    expect(endsAt([...parts, ...room(30)])).toBe(parts.length - 1 + 20);
  });
  it("doesn't take a breath inside a phrase for a resume", () => {
    const parts = [...room(5), ...talk(10), ...room(3), ...talk(10)]; // 300 ms
    expect(endsAt([...parts, ...room(30)])).toBe(parts.length - 1 + 14);
  });
  it("gives up after 8 s of nothing, ignoring a single blip", () => {
    const levels = [...room(30), 0.2, ...room(70)];
    expect(endsAt(levels)).toBe(79);
    expect(endOf(levels)).toEqual({ heard: false, silenceMs: 8000 });
  });
  it("gives up sooner when asked to (the rest of a chain: 4 s)", () => {
    expect(endsAt(room(60), 40)).toBe(39);
    expect(endOf(room(60), 40)).toEqual({ heard: false, silenceMs: 4000 });
  });
  it("doesn't take the noise suppressor settling for speech", () => {
    // Chromium, nothing said, noisy room (2026-11-28).
    const settling = [
      0, 0, 0.0145, 0.0153, 0.0113, 0.0103, 0.0086, 0.0076, 0.0068, 0.006, 0.0057, 0.0054, 0.005,
      0.0047, 0.0044, 0.0041, 0.0034, 0.0038, 0.0039, 0.0039,
    ];
    expect(endsAt([...settling, ...Array<number>(80).fill(0.0037)])).toBeGreaterThanOrEqual(79);
  });
  it("never ends on an analyser that reads only zeros", () => {
    expect(endsAt(Array<number>(200).fill(0))).toBe(-1);
  });
});

describe("isNoiseTranscript", () => {
  it("screens an echo of the Whisper prompt", () => {
    expect(isNoiseTranscript("A voice command for a phone assistant.")).toBe(true);
    expect(isNoiseTranscript("open YouTube")).toBe(false);
  });

  it("takes 'okay' for an answer only when the mic heard someone speak", () => {
    for (const said of ["Okay.", "ok", "OK!"]) {
      expect(isNoiseTranscript(said), said).toBe(true); // silence, and the wake check
      expect(isNoiseTranscript(said, true), said).toBe(false);
    }
    // Noise loud enough to count as speech still gets Whisper's stock phrases.
    expect(isNoiseTranscript("Thank you.", true)).toBe(true);
    expect(isNoiseTranscript("", true)).toBe(true);
  });

  it("screens an echo of every prompt a language setting uses", () => {
    for (const languages of ["en", "en-hi", "auto"]) {
      const { prompt, wakePrompt } = speechOptions(languages);
      expect(isNoiseTranscript(prompt), prompt).toBe(true);
      // A wake echo has no greeting, so the wake check drops it; what's left after the
      // name must not be taken for a command either.
      expect(isNoiseTranscript(wakePrompt.replace(/^Jarvis,?\s*/, "")), wakePrompt).toBe(true);
    }
    expect(isNoiseTranscript("torch on karo aur volume kam karo")).toBe(false);
    expect(isNoiseTranscript("torch on karo")).toBe(false);
  });
});

describe("Languages I speak", () => {
  it("forces English by default, as before", () => {
    expect(speechOptions(undefined)).toMatchObject({
      whisperLanguage: "en",
      chirpLanguages: ["en-US"],
    });
    expect(speechOptions("nonsense")).toEqual(speechOptions("en"));
  });

  it("lets Whisper detect the language when more than English is spoken", () => {
    expect(speechOptions("en-hi")).toMatchObject({ whisperLanguage: null });
    expect(speechOptions("auto")).toMatchObject({
      whisperLanguage: null,
      chirpLanguages: ["auto"],
    });
  });

  it("asks for Hinglish in Roman letters, so the direct commands can read it", () => {
    const { prompt, wakePrompt, chirpLanguages } = speechOptions("en-hi");
    expect(prompt).toMatch(/ke liye ek voice command hai/);
    expect(prompt).not.toMatch(/[\u0900-\u097F]/);
    expect(wakePrompt).toMatch(/^Jarvis\b/);
    expect(chirpLanguages).toEqual(["en-IN"]);
  });

  it("sends Groq no language for a mixed setting, and the setting's wake prompt", async () => {
    const forms: FormData[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        forms.push(init?.body as FormData);
        return new Response(JSON.stringify({ text: "torch on karo" }));
      }),
    );
    await transcribe(new Blob(["x"]), { groqKey: "gsk_a" });
    await transcribe(new Blob(["x"]), { groqKey: "gsk_a", languages: "en-hi" });
    await transcribe(new Blob(["x"]), { groqKey: "gsk_a", languages: "en-hi", wake: true });
    expect(forms.map((f) => f.get("language"))).toEqual(["en", null, null]);
    expect(forms[0].get("prompt")).toBe(speechOptions("en").prompt);
    expect(forms[1].get("prompt")).toBe(speechOptions("en-hi").prompt);
    expect(forms[2].get("prompt")).toBe("Jarvis, ek voice command hai.");
  });
});

describe("a chain cut by a pause", () => {
  it("is a transcript that stops on a joiner, however Whisper ends the line", () => {
    for (const t of [
      "Turn on the torch and",
      "Turn on the torch and...",
      "Turn on the torch and then.",
      "Set an alarm for 7, then",
      "Turn on the torch, also",
      "Turn on the torch plus",
      "torch on karo aur",
      "torch on karo phir…",
      "torch on karo fir",
      "Turn on the torch,",
      "Turn on the torch, -",
    ]) {
      expect(endsOnJoiner(t), t).toBe(true);
    }
  });

  it("is not a whole request, or a name or 'more' that ends on a joiner word", () => {
    for (const t of [
      "Turn on the torch.",
      "Turn on the torch and set an alarm for 7.",
      "Open the band app",
      "Open Disney Plus.",
      "Play something on Apple TV plus",
      "volume thoda aur",
      // "Later", not "and next": a whole request.
      "call Mum after that",
      "call Mum afterwards",
      "",
    ]) {
      expect(endsOnJoiner(t), t).toBe(false);
    }
  });

  it("joins the first part and the rest as one request", () => {
    expect(joinChain("Turn on the torch and...", "set an alarm for 7.")).toBe(
      "Turn on the torch and set an alarm for 7.",
    );
    expect(joinChain("Turn on the torch,", "set an alarm for 7")).toBe(
      "Turn on the torch, set an alarm for 7",
    );
  });

  it("with nothing more said, is the first part without its dangling joiner", () => {
    expect(joinChain("Turn on the torch and...", "")).toBe("Turn on the torch");
    expect(joinChain("Turn on the torch, and then.", " ")).toBe("Turn on the torch");
    expect(joinChain("torch on karo aur", "")).toBe("torch on karo");
    expect(joinChain("and...", "")).toBe("");
  });
});

afterEach(() => vi.unstubAllGlobals());

it("transcribes with the first of several pasted Groq keys", async () => {
  const auth: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      auth.push((init?.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ text: "open youtube" }));
    }),
  );
  expect(await transcribe(new Blob(["x"]), { groqKey: "gsk_first\ngsk_second" })).toBe(
    "open youtube",
  );
  expect(auth).toEqual(["Bearer gsk_first"]);
});

it("moves to the next Groq key when one is refused or out of quota, not on a bad recording", async () => {
  const auth: string[] = [];
  const replies = [
    new Response('{"error":{"message":"Rate limit reached for whisper (ASPH)"}}', { status: 429 }),
    new Response(JSON.stringify({ text: "open youtube" })),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      auth.push((init?.headers as Record<string, string>).Authorization);
      return replies.shift()!;
    }),
  );
  expect(await transcribe(new Blob(["x"]), { groqKey: "gsk_first\ngsk_second" })).toBe(
    "open youtube",
  );
  expect(auth).toEqual(["Bearer gsk_first", "Bearer gsk_second"]);

  // A 400 (the recording) fails the same on every key: one request, a plain reason.
  auth.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      auth.push((init?.headers as Record<string, string>).Authorization);
      return new Response('{"error":{"message":"file is too short"}}', { status: 400 });
    }),
  );
  const err = await transcribe(new Blob(["x"]), { groqKey: "gsk_first\ngsk_second" }).catch(
    (e: unknown) => e,
  );
  expect(auth).toEqual(["Bearer gsk_first"]);
  expect(sttErrorText(err)).toBe("Groq couldn't read the recording (HTTP 400: file is too short).");
});

it("says why transcription failed in plain words, never the provider's JSON", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"error":{"message":"Invalid API Key"}}', { status: 401 })),
  );
  const rejected = await transcribe(new Blob(["x"]), { groqKey: "gsk_a\ngsk_b" }).catch(
    (e: unknown) => e,
  );
  expect(sttErrorText(rejected)).toBe("Groq rejected the API key — check it in Settings.");
  vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"x"}', { status: 429 })));
  const limited = await transcribe(new Blob(["x"]), { groqKey: "gsk_a" }).catch((e: unknown) => e);
  expect(sttErrorText(limited)).not.toMatch(/[{}"]/);
  expect(sttErrorText(new Error("Network request to api.groq.com failed: boom"))).toMatch(
    /couldn't reach the speech service/,
  );
});

describe("MicRecorder segments (barge-in pre-roll)", () => {
  /** A MediaRecorder that hands over one chunk named after itself each time it's asked. */
  class FakeRecorder {
    static made: FakeRecorder[] = [];
    state: "inactive" | "recording" = "inactive";
    mimeType = "audio/webm";
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    readonly id = FakeRecorder.made.length;
    constructor() {
      FakeRecorder.made.push(this);
    }
    start() {
      this.state = "recording";
    }
    emit() {
      this.ondataavailable?.({ data: new Blob([`seg${this.id};`]) });
    }
    stop() {
      this.state = "inactive";
      this.onstop?.();
    }
  }
  let level = 0;

  function stubMic() {
    FakeRecorder.made = [];
    const track = { stop: vi.fn() };
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
    });
    vi.stubGlobal(
      "AudioContext",
      class {
        resume = async () => {};
        close = async () => {};
        createAnalyser = () => ({
          fftSize: 0,
          getFloatTimeDomainData: (out: Float32Array) => out.fill(level),
        });
        createMediaStreamSource = () => ({ connect: () => {} });
      },
    );
    return track;
  }

  afterEach(() => {
    vi.useRealTimers();
    level = 0;
  });

  it("keeps the segment begun before the newest one, and stops the rest", async () => {
    const track = stubMic();
    const mic = new MicRecorder();
    await mic.start();
    FakeRecorder.made[0].emit();
    mic.rotate();
    mic.rotate(); // segment 0 dropped, 1 and 2 running
    expect(FakeRecorder.made.map((r) => r.state)).toEqual(["inactive", "recording", "recording"]);
    FakeRecorder.made[1].emit();
    FakeRecorder.made[2].emit();
    mic.keepOlder();
    expect(FakeRecorder.made.map((r) => r.state)).toEqual(["inactive", "recording", "inactive"]);
    expect(mic.recording).toBe(true);

    const blob = await mic.stop();
    expect(await blob?.text()).toBe("seg1;");
    expect(track.stop).toHaveBeenCalled();
  });

  it("keeps the only segment when it never rotated, and drops the older one on stop", async () => {
    stubMic();
    const mic = new MicRecorder();
    await mic.start();
    mic.keepOlder();
    FakeRecorder.made[0].emit();
    expect(await (await mic.stop())?.text()).toBe("seg0;");

    await mic.start();
    mic.rotate();
    await mic.stop();
    expect(FakeRecorder.made.every((r) => r.state === "inactive")).toBe(true);
  });

  it("hands levels on until told to stop, and judges the end with what came before", async () => {
    stubMic();
    vi.useFakeTimers();
    const mic = new MicRecorder();
    await mic.start();
    const seen: number[] = [];
    mic.onLevels(
      (levels) => {
        seen.push(levels.length);
        return levels.length >= 3;
      },
      [0.5],
    );
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([2, 3]);

    // A barge-in's history: the room and the start of the words were heard while JARVIS
    // spoke, so only the trailing silence is left to hear.
    const done = vi.fn();
    const history = [...Array(10).fill(0.002), ...Array(6).fill(0.2)];
    mic.onSpeechEnd(done, undefined, history);
    level = 0.002;
    vi.advanceTimersByTime(1300);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toMatchObject({ heard: true });
    await mic.stop();
  });
});
