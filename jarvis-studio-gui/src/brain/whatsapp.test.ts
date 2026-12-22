import { describe, expect, it } from "vitest";
import { PC_LINK_WAIT_MS, PcWatch, WA_STALE_MS, whatsappDecision } from "./whatsapp";

describe("whatsappDecision", () => {
  const now = 1_000_000_000;

  it("leaves a command to the PC only while the link to it is up", () => {
    expect(whatsappDecision("pc_off", "online", now, now)).toBe("leave");
    expect(whatsappDecision("pc_off", "offline", now, now)).toBe("run");
    expect(whatsappDecision("pc_off", "idle", now, now)).toBe("run");
    expect(whatsappDecision("always", "online", now, now)).toBe("run");
  });

  it("doesn't run what came in while JARVIS was asleep", () => {
    expect(whatsappDecision("always", "offline", now - WA_STALE_MS - 1, now)).toBe("stale");
    expect(whatsappDecision("always", "offline", now - WA_STALE_MS + 1_000, now)).toBe("run");
    // …unless the PC is there to have answered it.
    expect(whatsappDecision("pc_off", "online", now - WA_STALE_MS - 1, now)).toBe("leave");
  });

  it("doesn't run what came while the PC was linked", () => {
    expect(whatsappDecision("pc_off", "offline", now - 5_000, now, now - 5_000)).toBe("unsure");
    expect(whatsappDecision("pc_off", "offline", now - 4_999, now, now - 5_000)).toBe("run");
    expect(whatsappDecision("pc_off", "online", now - 5_000, now, now - 5_000)).toBe("leave");
    expect(whatsappDecision("always", "offline", now - 5_000, now, now - 5_000)).toBe("run");
  });
});

describe("PcWatch", () => {
  const t = 1_000_000_000;
  /** What a look every 1.5 s says, from `from` on, for as long as it says "wait". */
  const waits = (w: PcWatch, state: string, from: number) => {
    let now = from;
    while (w.look(state, now) === "wait" && now - from < 10 * 60_000) now += 1_500;
    return now - from;
  };

  it("gives a drop of the link the same time, and then goes by it", () => {
    const w = new PcWatch(false);
    expect(w.look("connecting", t)).toBe("wait");
    expect(w.look("online", t + 1_500)).toBe("pc");
    expect(w.upUntil).toBe(0);
    // Commands up to here were the PC's.
    expect(waits(w, "offline", t + 3_000)).toBe(21_000);
    expect(w.upUntil).toBe(t + 3_000);
    expect(w.up).toBe(false);
    expect(w.look("connecting", t + 25_500)).toBe("phone");
    expect(w.look("online", t + 27_000)).toBe("pc");
  });

  it("waits again after a pause, since the PC may have come on", () => {
    const w = new PcWatch(false);
    waits(w, "offline", t);
    const back = t + 60 * 60_000;
    expect(w.look("offline", back)).toBe("wait");
    expect(w.upUntil).toBe(0); // it was off: what came meanwhile is the phone's
    expect(w.look("online", back + 1_500)).toBe("pc");
  });

  it("never waits for ever", () => {
    const longest = PC_LINK_WAIT_MS + 1_500;
    // The link looks up, dies, and doesn't come back.
    const w = new PcWatch(true);
    expect(w.look("online", t)).toBe("wait");
    expect(waits(w, "offline", t + 1_500)).toBeLessThanOrEqual(longest);
    // It works after all.
    expect(waits(new PcWatch(true), "online", t)).toBeLessThanOrEqual(6_000);
    // The clock is set back an hour in the middle of it.
    const c = new PcWatch(true);
    c.look("offline", t);
    c.look("offline", t + 1_500);
    expect(waits(c, "offline", t - 60 * 60_000)).toBeLessThanOrEqual(longest);
    expect(c.upUntil).toBeLessThanOrEqual(t - 60 * 60_000);
  });
});
