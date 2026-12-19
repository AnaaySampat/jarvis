import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The native engine as poll_speaking reports it: silent for `startAfter` polls, then
// speaking for `speakingFor` polls (0 = it never starts).
let polls = 0;
const spoken: string[] = [];
let startAfter = 0;
let speakingFor = 0;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: { text?: string }) => {
    if (cmd === "plugin:phone|speak") spoken.push(args?.text ?? "");
    if (cmd === "plugin:phone|poll_speaking") {
      polls++;
      return { speaking: polls > startAfter && polls <= startAfter + speakingFor };
    }
    return { ok: true };
  },
}));
vi.mock("../tools/httpClient", () => ({ inTauri: () => true }));

const { webSpeechTTS, onSpeechTrouble, SPEECH_START_GRACE_MS, NO_START_WARNING } = await import(
  "./webspeech"
);

const ANSWER =
  "An alpha-bromo acid is a carboxylic acid with a bromine atom on the alpha carbon. ".repeat(8);

/** How long speak() holds the turn, in fake ms. */
async function held(text: string, during?: (ms: number) => void, step = 50): Promise<number> {
  const t0 = Date.now();
  let done = false;
  void webSpeechTTS.speak(text).then(() => (done = true));
  while (!done) {
    await vi.advanceTimersByTimeAsync(step);
    during?.(Date.now() - t0);
  }
  return Date.now() - t0;
}

beforeEach(() => {
  vi.useFakeTimers();
  polls = 0;
});
afterEach(() => vi.useRealTimers());

it("says an answer is on screen when it is only a chart, never its JSON", async () => {
  startAfter = 1;
  speakingFor = 10;
  spoken.length = 0;
  await held('[CHART type="bar"]{"labels":["Apples"],"values":[3]}[/CHART]');
  await held('Apples lead.\n[CHART type="bar"]{"labels":["Apples"],"values":[3]}[/CHART]');
  expect(spoken).toEqual(["It's on screen.", "Apples lead."]);
  await expect(webSpeechTTS.speak("")).resolves.toBe(false);
});

it("holds the turn while the engine speaks and lets go when it stops", async () => {
  startAfter = 2;
  speakingFor = 40; // ~6 s of speech
  const ms = await held(ANSWER);
  expect(ms).toBeGreaterThan(5_000);
  expect(ms).toBeLessThan(7_500);
});

it("waits for a slow start: a cold engine or a network voice", async () => {
  startAfter = 40; // ~6 s before onStart
  speakingFor = 20;
  const ms = await held(ANSWER);
  expect(ms).toBeGreaterThan(8_000);
});

it("lets go when speech never starts, instead of sitting out the length ceiling", async () => {
  // The engine dropped it (text over its limit, a voice that can't speak): no onStart.
  // This used to hold a 600-char answer for 49 s, a long one for 3 minutes.
  startAfter = 0;
  speakingFor = 0;
  expect(await held(ANSWER)).toBeLessThanOrEqual(SPEECH_START_GRACE_MS + 200);
  polls = 0;
  expect(await held(ANSWER.repeat(8))).toBeLessThanOrEqual(SPEECH_START_GRACE_MS + 200);
});

it("holds a long reply for as long as it's spoken, past the old 3-minute cap", async () => {
  // 6,000 characters, spoken natively in pieces: ~7 minutes of speech.
  startAfter = 2;
  speakingFor = (7 * 60_000) / 150;
  const ms = await held("Bromine adds to the alpha carbon. ".repeat(176), undefined, 1_000);
  expect(ms).toBeGreaterThan(7 * 60_000);
  expect(ms).toBeLessThan(7 * 60_000 + 2_000);
});

it("STOP ends the wait at once", async () => {
  startAfter = 1;
  speakingFor = 400;
  const ms = await held(ANSWER, (t) => {
    if (t >= 1_000) void webSpeechTTS.stop();
  });
  expect(ms).toBeLessThan(1_200);
});

it("says once a session that speech never started, short reply or long", async () => {
  startAfter = 0;
  speakingFor = 0;
  const trouble = vi.fn();
  onSpeechTrouble(trouble);
  try {
    // A short reply's length ceiling ends the wait before the start grace does.
    expect(await held("It's 7:05.")).toBeLessThan(SPEECH_START_GRACE_MS);
    expect(trouble).toHaveBeenCalledWith(NO_START_WARNING);
    polls = 0;
    expect(await held(ANSWER)).toBeLessThanOrEqual(SPEECH_START_GRACE_MS + 200);
    expect(trouble).toHaveBeenCalledOnce();
  } finally {
    onSpeechTrouble(null);
  }
});
