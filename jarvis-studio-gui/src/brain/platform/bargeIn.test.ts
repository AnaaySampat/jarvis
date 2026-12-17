/* Barge-in (bargeIn.ts) with a stand-in mic: the levels it would read are fed by hand, and
 * the onset is the core's own (voice.barge_in). */
import { describe, expect, it, vi } from "vitest";
import { BARGE_ROTATE_TICKS, BargeInWatch, type BargeRecorder } from "./bargeIn";

class FakeMic implements BargeRecorder {
  levels: number[] = [];
  tick: ((levels: number[]) => boolean | void) | null = null;
  done = false;
  start = vi.fn(async () => {});
  rotate = vi.fn();
  keepOlder = vi.fn();
  cancel = vi.fn();
  onLevels(fn: (levels: number[]) => boolean | void) {
    this.tick = fn;
  }
  /** One 100 ms tick at `level`; false once the watch has stopped reading. */
  hear(level: number, times = 1): void {
    for (let i = 0; i < times && !this.done; i += 1) {
      this.levels.push(level);
      if (this.tick?.(this.levels) === true) this.done = true;
    }
  }
}

function watchWith(mic: FakeMic) {
  const onBargeIn = vi.fn();
  const watch = new BargeInWatch<FakeMic>({ onBargeIn, recorder: () => mic });
  return { watch, onBargeIn };
}

describe("barge-in while a reply is read", () => {
  it("hands the recording over the moment the user starts talking", async () => {
    const mic = new FakeMic();
    const { watch, onBargeIn } = watchWith(mic);
    expect(await watch.start()).toBe(true);
    expect(watch.watching).toBe(true);
    mic.hear(0.004, 20); // the room while JARVIS talks in the earbuds
    mic.hear(0.08, 2);
    expect(onBargeIn).not.toHaveBeenCalled();
    mic.hear(0.08); // 300 ms of a voice
    expect(onBargeIn).toHaveBeenCalledTimes(1);
    const [recorder, levels] = onBargeIn.mock.calls[0]!;
    expect(recorder).toBe(mic);
    expect(levels).toHaveLength(23);
    expect(mic.keepOlder).toHaveBeenCalled();
    expect(mic.done).toBe(true); // it stops reading the mic; the recording goes on
    expect(watch.watching).toBe(false);
    // The reply's end stops the watch, not the recording that's now the user's.
    watch.stop();
    expect(mic.cancel).not.toHaveBeenCalled();
  });

  it("drops what it recorded, unheard, when the reply ends with nobody talking", async () => {
    const mic = new FakeMic();
    const { watch, onBargeIn } = watchWith(mic);
    await watch.start();
    mic.hear(0.004, 40);
    watch.stop();
    expect(mic.cancel).toHaveBeenCalledTimes(1);
    mic.hear(0.08, 5); // a late tick after the stop reads nothing
    expect(mic.done).toBe(true);
    expect(onBargeIn).not.toHaveBeenCalled();
  });

  it("keeps only the last segments of a long reply", async () => {
    const mic = new FakeMic();
    const { watch } = watchWith(mic);
    await watch.start();
    mic.hear(0.004, BARGE_ROTATE_TICKS - 1);
    expect(mic.rotate).not.toHaveBeenCalled();
    mic.hear(0.004);
    expect(mic.rotate).toHaveBeenCalledTimes(1);
    mic.hear(0.004, BARGE_ROTATE_TICKS * 3);
    expect(mic.rotate).toHaveBeenCalledTimes(4);
    watch.stop();
  });

  it("opens one mic at a time, and none when stopped before it opened", async () => {
    const mic = new FakeMic();
    const make = vi.fn(() => mic);
    const watch = new BargeInWatch<FakeMic>({ onBargeIn: vi.fn(), recorder: make });
    const starting = watch.start();
    watch.stop(); // the reply ended while Android was still opening the mic
    expect(await starting).toBe(false);
    expect(mic.cancel).toHaveBeenCalledTimes(1);
    expect(watch.watching).toBe(false);

    const again = new FakeMic();
    make.mockReturnValue(again);
    await watch.start();
    await watch.start(); // already watching: no second mic
    expect(make).toHaveBeenCalledTimes(2);
    watch.stop();
  });

  it("stays quiet when the mic is refused, and lets a failing check pass a tick", async () => {
    const refused = new FakeMic();
    refused.start.mockRejectedValueOnce(new Error("NotAllowedError"));
    expect(await watchWith(refused).watch.start()).toBe(false);

    const mic = new FakeMic();
    const onBargeIn = vi.fn();
    const onset = vi.fn(() => {
      throw new Error("jarvis-core voice.barge_in: restarting after a failure");
    });
    const watch = new BargeInWatch<FakeMic>({ onBargeIn, recorder: () => mic, onset });
    await watch.start();
    mic.hear(0.08, 5);
    expect(onset).toHaveBeenCalledTimes(5);
    expect(onBargeIn).not.toHaveBeenCalled();
    expect(mic.done).toBe(false);
    watch.stop();
  });
});
