import { afterEach, describe, expect, it, vi } from "vitest";
import { endsOnJoiner, isNoiseTranscript, joinChain, speechEnd, transcribe } from "./stt";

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
    const settling = [0, 0, 0.0145, 0.0153, 0.0113, 0.0103, 0.0086, 0.0076, 0.0068, 0.006, 0.0057,
      0.0054, 0.005, 0.0047, 0.0044, 0.0041, 0.0034, 0.0038, 0.0039, 0.0039];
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

it("asks the recogniser for the chosen language, with a matching hint", async () => {
  let form: FormData | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      form = init?.body as FormData;
      return new Response(JSON.stringify({ text: "accendi la torcia" }));
    }),
  );
  expect(await transcribe(new Blob(["x"]), { groqKey: "gsk", language: "it-IT" })).toBe(
    "accendi la torcia",
  );
  // Whisper wants the bare code; the prompt is the Italian hint, not the English one.
  expect(form?.get("language")).toBe("it");
  expect(String(form?.get("prompt"))).toContain("italiano");
});

it("screens an echo of the Italian prompt, so silence stays silence", () => {
  expect(isNoiseTranscript("Un comando vocale per un assistente sul telefono, in italiano.")).toBe(
    true,
  );
  expect(isNoiseTranscript("Grazie per aver guardato!")).toBe(true);
  expect(isNoiseTranscript("accendi la torcia")).toBe(false);
});
