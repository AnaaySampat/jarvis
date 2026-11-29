import { afterEach, describe, expect, it, vi } from "vitest";
import { isNoiseTranscript, speechEnded, transcribe } from "./stt";

describe("speechEnded", () => {
  const room = (n: number) => Array<number>(n).fill(0.004);
  const talk = (n: number) => Array.from({ length: n }, (_, i) => (i % 4 === 3 ? 0.03 : 0.08));
  /** The tick it first says "done" on, fed one tick at a time as the recorder does. */
  const endsAt = (levels: number[]) => levels.findIndex((_, i) => speechEnded(levels.slice(0, i + 1)));

  it("ends 1.4 s after the speaker stops, not before", () => {
    expect(endsAt([...room(5), ...talk(20), ...room(30)])).toBe(5 + 20 - 1 + 14);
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
  it("gives up after 8 s of nothing, ignoring a single blip", () => {
    expect(endsAt([...room(30), 0.2, ...room(70)])).toBe(79);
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
