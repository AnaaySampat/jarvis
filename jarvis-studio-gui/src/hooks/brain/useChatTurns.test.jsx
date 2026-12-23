/* A request typed while JARVIS is busy (2026-12-11): the home bar dropped it without a
 * word, and a long reply is read out for minutes. Now a request that comes while the reply
 * is only being read stops the reading and goes, as a spoken one does; one that comes
 * while JARVIS is still working on the last is refused with a warning, and the caller
 * hears it wasn't sent (so the typed text can come back). The brain and the voice are
 * stand-ins. */
import { useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The voice: a reply is read until stop() (or, `stopWorks: false`, for ever).
const voice = { stopWorks: true, release: null };
vi.mock("../../brain/platform/webspeech", () => ({
  webSpeechTTS: {
    speak: vi.fn(
      () =>
        new Promise((resolve) => {
          voice.release = resolve;
        }),
    ),
    stop: vi.fn(async () => {
      if (voice.stopWorks) voice.release?.();
    }),
  },
}));
vi.mock("../../brain/workflow", () => ({
  WorkflowJournal: class {
    list() {
      return [];
    }
  },
}));
vi.mock("../../brain/turnTiming", () => ({ timingLine: () => "" }));

const { webSpeechTTS } = await import("../../brain/platform/webspeech");
const { BUSY_WARNING, SPEECH_STOP_WAIT_MS } = await import("./shared");
const { useChatTurns } = await import("./useChatTurns");

let turns;
let props;
let renderer;
let status;
function App(input) {
  const value = useChatTurns(input);
  useEffect(() => {
    turns = value;
  });
  return null;
}

/** The brain's next answer, held until the test lets it go. */
function heldAnswer() {
  let answer;
  props.brainRef.current.ask.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  return (text) => answer(text);
}

beforeEach(async () => {
  Object.assign(voice, { stopWorks: true, release: null });
  status = "idle";
  props = {
    brainRef: {
      current: {
        ask: vi.fn(async (text) => `About ${text}.`),
        // A switch that runs beside a working turn (brain runsAlongside): only the torch.
        runsAlongside: vi.fn((text) => text === "turn on the torch"),
        askAlongside: vi.fn(async () => "The flashlight is on."),
      },
    },
    busyRef: { current: false },
    userInteractedRef: { current: false },
    mutedRef: { current: false },
    voiceMarksRef: { current: null },
    wakeCaptureRef: { current: false },
    phoneTaskStopRef: { current: false },
    turnAbortRef: { current: null },
    storedRef: { current: {} },
    pcRef: { current: null },
    pcCommandRef: { current: null },
    setStatus: vi.fn((s) => {
      status = s;
    }),
    beginChat: vi.fn(async () => ({ request: {}, finish: vi.fn(async () => {}) })),
    pushWarning: vi.fn(),
    sendConfig: vi.fn(),
  };
  await act(async () => {
    renderer = create(<App {...props} />);
  });
});

afterEach(async () => {
  voice.release?.(); // let a reply still being read go
  await act(async () => renderer?.unmount());
  vi.useRealTimers();
  vi.mocked(webSpeechTTS.speak).mockClear();
  vi.mocked(webSpeechTTS.stop).mockClear();
});

/** Send `text` without waiting for its turn to end: `{ turn }` is that wait. */
async function type(text) {
  let turn;
  await act(async () => {
    turn = turns.sendMessage(text);
  });
  return { turn };
}

describe("a request typed while JARVIS is busy", () => {
  it.each([true, false])("waits for saved keys on first launch (stop=%s)", async (stop) => {
    props.mutedRef.current = true;
    await act(async () => renderer.update(<App key="launch" {...props} secretsReady={false} />));
    const { turn } = await type("What is the capital of Peru?");
    expect(props.brainRef.current.ask).not.toHaveBeenCalled();
    if (stop) props.turnAbortRef.current.abort();
    await act(async () => renderer.update(<App key="launch" {...props} secretsReady />));
    await act(async () => {
      await turn;
    });
    expect(props.brainRef.current.ask).toHaveBeenCalledTimes(stop ? 0 : 1);
    expect(props.busyRef.current).toBe(false);
  });

  it("stops the reading of the last reply and goes", async () => {
    const { turn: first } = await type("alpha bromo acid");
    expect(status).toBe("speaking");
    expect(webSpeechTTS.speak).toHaveBeenCalledWith("About alpha bromo acid.");

    const { turn: second } = await type("and its uses");
    await act(async () => first);
    expect(webSpeechTTS.stop).toHaveBeenCalled();
    await expect(first).resolves.toBe(true);
    await act(async () => {
      await vi.waitFor(() => expect(webSpeechTTS.speak).toHaveBeenCalledTimes(2));
    });
    expect(props.brainRef.current.ask.mock.calls.map((c) => c[0])).toEqual([
      "alpha bromo acid",
      "and its uses",
    ]);
    // The second reply is read in its turn, and that turn then ends too.
    expect(webSpeechTTS.speak).toHaveBeenLastCalledWith("About and its uses.");
    expect(props.pushWarning).not.toHaveBeenCalled();
    voice.release();
    await act(async () => second);
    await expect(second).resolves.toBe(true);
    expect(props.busyRef.current).toBe(false);
  });

  it("is refused with a warning while JARVIS is still working on the last one", async () => {
    const answer = heldAnswer();
    const { turn: first } = await type("plan my week");
    expect(status).toBe("thinking");

    let second;
    await act(async () => {
      second = await turns.sendMessage("and the weather");
    });
    expect(second).toBe(false);
    expect(props.pushWarning).toHaveBeenCalledWith(BUSY_WARNING);
    expect(webSpeechTTS.stop).not.toHaveBeenCalled(); // nothing is being read yet
    expect(props.brainRef.current.ask).toHaveBeenCalledTimes(1);

    await act(async () => answer("Here's the plan."));
    voice.release();
    await act(async () => first);
    await expect(first).resolves.toBe(true);
    expect(props.busyRef.current).toBe(false);
  });

  it("is refused with a warning when the reading won't stop in time", async () => {
    voice.stopWorks = false;
    const { turn: first } = await type("alpha bromo acid");
    expect(status).toBe("speaking");

    vi.useFakeTimers();
    let second;
    const sending = turns.sendMessage("and its uses").then((sent) => (second = sent));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SPEECH_STOP_WAIT_MS - 100);
    });
    expect(second).toBeUndefined(); // still giving the reading its chance to stop
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    await sending;
    expect(second).toBe(false);
    expect(props.pushWarning).toHaveBeenCalledWith(BUSY_WARNING);
    expect(props.brainRef.current.ask).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    voice.release();
    await act(async () => first);
  });

  it("runs a switch that leaves the screen alone beside the working turn", async () => {
    const answer = heldAnswer();
    const { turn: first } = await type("plan my week");

    let second;
    await act(async () => {
      second = await turns.sendMessage("turn on the torch");
    });
    expect(second).toBe(true);
    expect(props.pushWarning).not.toHaveBeenCalled();
    expect(props.brainRef.current.askAlongside).toHaveBeenCalledWith(
      "turn on the torch",
      expect.anything(),
    );
    const chat = await props.beginChat.mock.results[1].value;
    expect(props.beginChat.mock.calls[1][0]).toBe("turn on the torch");
    expect(chat.finish).toHaveBeenCalledWith("The flashlight is on.");
    // The working turn is still the one turn: still busy, still thinking, nothing read.
    expect(props.busyRef.current).toBe(true);
    expect(status).toBe("thinking");
    expect(webSpeechTTS.speak).not.toHaveBeenCalled();
    expect(props.brainRef.current.ask).toHaveBeenCalledTimes(1);

    await act(async () => answer("Here's the plan."));
    voice.release();
    await act(async () => first);
    expect(props.busyRef.current).toBe(false);
  });

  it("runs the switch without cutting short the reply being read", async () => {
    const { turn: first } = await type("alpha bromo acid");
    expect(status).toBe("speaking");

    let second;
    await act(async () => {
      second = await turns.sendMessage("turn on the torch");
    });
    expect(second).toBe(true);
    expect(webSpeechTTS.stop).not.toHaveBeenCalled();
    expect(status).toBe("speaking");
    expect(props.brainRef.current.askAlongside).toHaveBeenCalledTimes(1);

    voice.release();
    await act(async () => first);
    await expect(first).resolves.toBe(true);
  });

  it("turns the switch away too when it isn't a plain request", async () => {
    const answer = heldAnswer();
    const { turn: first } = await type("plan my week");

    let second;
    await act(async () => {
      second = await turns.sendMessage("turn on the torch", "Run torch routine");
    });
    expect(second).toBe(false);
    expect(props.pushWarning).toHaveBeenCalledWith(BUSY_WARNING);
    expect(props.brainRef.current.askAlongside).not.toHaveBeenCalled();

    await act(async () => answer("Here's the plan."));
    voice.release();
    await act(async () => first);
  });

  it("says so in the chat when the switch turned out not to be available", async () => {
    const answer = heldAnswer();
    const { turn: first } = await type("plan my week");
    props.brainRef.current.askAlongside.mockResolvedValueOnce(undefined);

    await act(async () => {
      await turns.sendMessage("turn on the torch");
    });
    const chat = await props.beginChat.mock.results[1].value;
    expect(chat.finish).toHaveBeenCalledWith(BUSY_WARNING);

    await act(async () => answer("Here's the plan."));
    voice.release();
    await act(async () => first);
  });

  it("sends nothing for an empty request", async () => {
    let sent;
    await act(async () => {
      sent = await turns.sendMessage("   ");
    });
    expect(sent).toBe(false);
    expect(props.brainRef.current.ask).not.toHaveBeenCalled();
    expect(props.pushWarning).not.toHaveBeenCalled();
  });
});

describe("a request that ends on an error", () => {
  const QUOTA =
    "I've used up the free quota on every model I can reach, sir. It should free up in about 20 minutes.";
  const exhausted = (status) =>
    Object.assign(new Error(QUOTA), {
      name: "ExhaustedError",
      lastError: Object.assign(new Error(`groq ${status}`), { name: "ProviderError" }),
    });

  /** Sends `text` with the brain failing on `error`; the reply's finish call. */
  async function failWith(error, acted) {
    const finish = vi.fn(async () => {});
    props.beginChat.mockResolvedValueOnce({ request: {}, finish, acted: () => acted });
    props.brainRef.current.ask.mockRejectedValueOnce(error);
    const { turn } = await type("what's the weather");
    await act(async () => {
      await vi.waitFor(() => expect(finish).toHaveBeenCalled());
    });
    voice.release?.(); // the reply is read out like any other
    await act(async () => turn);
    return finish.mock.calls[0];
  }

  it("says why in plain words, with the one fix under it", async () => {
    expect(await failWith(exhausted(429), false)).toEqual([QUOTA, { fix: "keys" }]);
    expect(await failWith(new TypeError("x is undefined"), false)).toEqual([
      "Something went wrong before I could answer.",
      { fix: "retry", retry: { text: "what's the weather" } },
    ]);
  });

  it("never offers to try again once a step of the request started", async () => {
    const [text, fix] = await failWith(new TypeError("x is undefined"), true);
    expect(text).toMatch(/check Tasks before trying again/);
    expect(fix).toEqual({ fix: "tasks" });
  });
});

describe('a reply while "Hey Jarvis"\'s command is recorded', () => {
  it("is read once the recording ends, so the recording doesn't hear it", async () => {
    props.wakeCaptureRef.current = true;
    const { turn } = await type("alpha bromo acid");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120));
    });
    expect(webSpeechTTS.speak).not.toHaveBeenCalled();
    expect(props.busyRef.current).toBe(true);

    props.wakeCaptureRef.current = false;
    await act(async () => {
      await vi.waitFor(() =>
        expect(webSpeechTTS.speak).toHaveBeenCalledWith("About alpha bromo acid."),
      );
    });
    voice.release();
    await act(async () => turn);
    expect(props.busyRef.current).toBe(false);
  });
});

describe("onReplySpoken (conversation mode's follow-up window)", () => {
  it("runs once the reply was read to the end, with JARVIS free to listen", async () => {
    let busyThen;
    const onReplySpoken = vi.fn(() => {
      busyThen = props.busyRef.current;
    });
    let turn;
    await act(async () => {
      turn = turns.sendMessage("what's the weather", undefined, undefined, false, {
        onReplySpoken,
      });
    });
    expect(status).toBe("speaking");
    expect(onReplySpoken).not.toHaveBeenCalled();
    voice.release(true); // read to the end
    await act(async () => turn);
    expect(onReplySpoken).toHaveBeenCalledOnce();
    expect(busyThen).toBe(false);
  });

  it("doesn't run when the reading was cut short, or nothing was read", async () => {
    const onReplySpoken = vi.fn();
    let turn;
    await act(async () => {
      turn = turns.sendMessage("tell me a story", undefined, undefined, false, { onReplySpoken });
    });
    voice.release(false); // stopped mid-reply
    await act(async () => turn);
    props.mutedRef.current = true;
    await act(async () => {
      await turns.sendMessage("and another", undefined, undefined, false, { onReplySpoken });
    });
    expect(onReplySpoken).not.toHaveBeenCalled();
  });
});

describe("in the car (hands-free with earbuds)", () => {
  it("makes even a typed request spoken, and tells the brain it's driving", async () => {
    props.handsFreeRef = { current: { driving: true } };
    await act(async () => renderer.update(<App {...props} />));
    const { turn } = await type("what's next on my calendar");
    voice.release?.();
    await act(async () => turn);
    expect(props.brainRef.current.ask.mock.calls[0][4]).toMatchObject({
      spoken: true,
      driving: true,
    });

    props.handsFreeRef.current = { driving: false };
    const { turn: next } = await type("and after that");
    voice.release?.();
    await act(async () => next);
    expect(props.brainRef.current.ask.mock.calls[1][4]).not.toHaveProperty("driving");
    expect(props.brainRef.current.ask.mock.calls[1][4]).not.toHaveProperty("spoken");
  });
});

describe("a press on a page (runAction, quiet)", () => {
  it("runs the action without a turn in the chat, and leaves saying what failed to the page", async () => {
    const executeAction = vi.fn(async () => ({ ok: false, summary: "The TV didn't answer." }));
    props.brainRef.current.executeAction = executeAction;
    const spec = { type: "tv_control", do: "mute" };
    expect(await turns.runAction(spec, { quiet: true })).toEqual({
      ok: false,
      summary: "The TV didn't answer.",
    });
    expect(executeAction).toHaveBeenCalledWith(spec);
    expect(props.beginChat).not.toHaveBeenCalled();
    expect(props.pushWarning).not.toHaveBeenCalled();
    await act(async () => void (await turns.runAction(spec)));
    expect(props.beginChat).toHaveBeenCalledTimes(1);
    expect(props.pushWarning).toHaveBeenCalledWith("The TV didn't answer.");
  });

  it("answers in words when the action throws", async () => {
    props.brainRef.current.executeAction = vi.fn(async () => {
      throw new Error("boom");
    });
    const r = await turns.runAction({ type: "device", do: "mute" }, { quiet: true });
    expect(r).toMatchObject({ ok: false, summary: expect.any(String) });
  });
});
