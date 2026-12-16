import { act, create } from "react-test-renderer";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

const tts = vi.hoisted(() => {
  let endSpeech = () => {};
  return {
    speak: vi.fn(
      () =>
        new Promise((resolve) => {
          endSpeech = resolve;
        }),
    ),
    stop: vi.fn(() => {
      endSpeech();
      return Promise.resolve();
    }),
  };
});
vi.mock("../../brain/platform/webspeech", () => ({ webSpeechTTS: tts }));

import { useChatTurns } from "./useChatTurns";

afterEach(() => vi.unstubAllGlobals());

function stubStorage() {
  const values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: (k) => values.delete(k),
  });
}

async function harness(ask) {
  stubStorage();
  const ref = (current) => ({ current });
  const props = {
    brainRef: ref({ ask }),
    busyRef: ref(false),
    userInteractedRef: ref(false),
    mutedRef: ref(false),
    voiceMarksRef: ref(null),
    phoneTaskStopRef: ref(false),
    turnAbortRef: ref(null),
    storedRef: ref({}),
    pcRef: ref(null),
    pcCommandRef: ref(null),
    setStatus: vi.fn(),
    beginChat: vi.fn(async () => ({ request: {}, finish: vi.fn(async () => {}) })),
    pushWarning: vi.fn(),
    sendConfig: vi.fn(),
  };
  let api;
  function Harness() {
    api = useChatTurns(props);
    return null;
  }
  await act(async () => {
    create(createElement(Harness));
  });
  return { props, send: (t) => api.sendMessage(t) };
}

it("a request sent while JARVIS only reads an answer out cuts the speech short and runs", async () => {
  const ask = vi.fn(async (t) => `answer to ${t}`);
  const { props, send } = await harness(ask);
  let first;
  await act(async () => {
    first = send("one");
    await vi.waitFor(() => expect(tts.speak).toHaveBeenCalledWith("answer to one"));
  });
  expect(props.busyRef.current).toBe(true);
  let second;
  await act(async () => {
    second = send("two");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  });
  expect(tts.stop).toHaveBeenCalled();
  expect(await first).toBe(true);
  tts.stop();
  expect(await second).toBe(true);
});

it("a request sent mid-request isn't taken, and says so", async () => {
  let release;
  const ask = vi.fn(
    () =>
      new Promise((r) => {
        release = r;
      }),
  );
  const { send } = await harness(ask);
  let first;
  await act(async () => {
    first = send("one");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  });
  expect(await send("two")).toBe(false);
  expect(ask).toHaveBeenCalledOnce();
  await act(async () => {
    release("done");
    await vi.waitFor(() => expect(tts.speak).toHaveBeenCalledWith("done"));
    tts.stop();
  });
  expect(await first).toBe(true);
});

it("a STOPped request resolves null, not a failure (so a routine isn't run again)", async () => {
  const ask = vi.fn(() => new Promise(() => {}));
  const { props, send } = await harness(ask);
  let pending;
  await act(async () => {
    pending = send("one");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  });
  await act(async () => props.turnAbortRef.current.abort());
  expect(await pending).toBeNull();
});
