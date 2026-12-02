import { describe, expect, it, vi } from "vitest";
import { settleOrStop } from "./shared";

describe("settleOrStop (the chat's STOP)", () => {
  it("passes the turn's answer through when nobody pressed STOP", async () => {
    const stop = new AbortController();
    await expect(settleOrStop(Promise.resolve("Done."), stop.signal)).resolves.toEqual({
      value: "Done.",
    });
  });

  it("keeps the stopped turn's own answer when it winds down in time", async () => {
    const stop = new AbortController();
    let finish;
    const work = new Promise((r) => (finish = r));
    const out = settleOrStop(work, stop.signal, 1_000);
    stop.abort();
    finish("Stopped.");
    await expect(out).resolves.toEqual({ value: "Stopped." });
  });

  it("lets go of a turn that hasn't wound down within the grace period", async () => {
    vi.useFakeTimers();
    try {
      const stop = new AbortController();
      const out = settleOrStop(new Promise(() => {}), stop.signal, 1_500);
      stop.abort();
      await vi.advanceTimersByTimeAsync(1_500);
      await expect(out).resolves.toEqual({ stopped: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes a failure through", async () => {
    const stop = new AbortController();
    await expect(settleOrStop(Promise.reject(new Error("x")), stop.signal)).rejects.toThrow("x");
  });
});
