import { beforeEach, describe, expect, it, vi } from "vitest";

// A localStorage the store's KV picks up at import, so each test can start empty.
const stored = vi.hoisted(() => {
  const m = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, String(v)),
      removeItem: (k: string) => void m.delete(k),
    },
  });
  return m;
});

// The native watcher (StandingIntents.kt): what it was handed, and what it answers.
const native = vi.hoisted(() => ({
  watch: [] as unknown[],
  state: { ok: true, homes: 1, access: true } as unknown,
  fires: null as unknown,
}));
vi.mock("../platform", () => ({
  intentsSync: vi.fn(async (watch: unknown[]) => {
    native.watch = watch;
    return native.state;
  }),
  pollIntentFires: vi.fn(async () => native.fires),
}));

import {
  addIntent,
  cancelIntent,
  describeIntents,
  intentNote,
  intentTrigger,
  listIntents,
  syncIntentFires,
} from "./intents";
import { routineTurn } from "./routines";

const NOW = new Date(2026, 11, 3, 9, 0).getTime();
const DAY = 86_400_000;

beforeEach(() => {
  stored.clear();
  native.watch = [];
  native.state = { ok: true, homes: 1, access: true };
  native.fires = null;
});

describe("standing intents", () => {
  it("fires a mention once a day, three times, and says so in the request note", async () => {
    const set = await addIntent({ remind: "the prescription", about: "pharmacy, chemist" }, NOW);
    expect(set).toMatchObject({ ok: true });
    expect(set.summary).toContain("when you mention “pharmacy” or “chemist”");
    expect(intentNote("I walked past the pharmacist", NOW)).toBe("");
    const note = intentNote("Where's the nearest pharmacy?", NOW);
    expect(note).toContain("STANDING REMINDERS");
    expect(note).toContain("- the prescription (set 2026-12-03)");
    expect(intentNote("pharmacy", NOW + 1000)).toBe(""); // the cooldown
    expect(intentNote("chemist", NOW + DAY)).not.toBe("");
    expect(intentNote("chemist", NOW + 2 * DAY)).not.toBe("");
    expect(intentNote("chemist", NOW + 3 * DAY)).toBe(""); // used up
    expect(listIntents(NOW + 3 * DAY)[0]).toMatchObject({ state: "done", fires: 3 });
  });

  it("'next time' fires once", async () => {
    await addIntent({ remind: "book the service", about: "car", times: "1" }, NOW);
    expect(intentNote("the car is making a noise", NOW)).not.toBe("");
    expect(intentNote("the car again", NOW + 2 * DAY)).toBe("");
  });

  it("fires on its routine's turn", async () => {
    await addIntent({ remind: "water the plants", routine: "morning" }, NOW);
    expect(
      intentNote(routineTurn({ name: "morning", prompt: "weather", days: "daily" }), NOW),
    ).toContain("water the plants");
  });

  it("hands home and message intents to the phone, and counts what it fired", async () => {
    await addIntent({ remind: "the prescription", when: "home" }, NOW);
    await addIntent({ remind: "ask about Sunday", from: "Mum" }, NOW);
    expect(native.watch).toMatchObject([
      { on: "home", text: "the prescription", left: 3, notBefore: 0 },
      { on: "message", from: "Mum", text: "ask about Sunday" },
    ]);
    const homeId = (native.watch[0] as { id: string }).id;
    native.fires = { seq: 1, fires: [{ seq: 1, id: homeId, at: NOW + 1000 }] };
    expect(await syncIntentFires()).toBe(1);
    expect(listIntents(NOW + 2000).find((i) => i.on === "home")).toMatchObject({ fires: 1 });
    expect(native.watch[0]).toMatchObject({ left: 2, notBefore: NOW + 1000 + DAY });
    // The same log again counts nothing new.
    native.fires = { seq: 1, fires: [] };
    expect(await syncIntentFires()).toBe(0);
    expect(listIntents(NOW + 2000).find((i) => i.on === "home")).toMatchObject({ fires: 1 });
  });

  it("says plainly when an intent can't fire on this phone yet", async () => {
    native.state = { ok: true, homes: 0, access: false };
    expect((await addIntent({ remind: "x", when: "home" }, NOW)).summary).toContain(
      "I don't know your home Wi-Fi",
    );
    expect((await addIntent({ remind: "y", from: "Dad" }, NOW)).summary).toContain(
      "notification access is off",
    );
    native.state = null; // off-device: no watcher at all
    expect(await addIntent({ remind: "z", when: "home" }, NOW)).toMatchObject({ ok: false });
  });

  it("lists and cancels only when asked, by its words", async () => {
    await addIntent({ remind: "the prescription", when: "home" }, NOW);
    await addIntent({ remind: "ask about Sunday", from: "Mum" }, NOW);
    expect(describeIntents(NOW).summary).toMatch(/^2 standing reminders:/);
    expect(intentTrigger(listIntents(NOW)[1])).toBe("when Mum messages you");
    expect(await cancelIntent("nothing like it", NOW)).toMatchObject({ ok: false });
    expect(await cancelIntent("mum", NOW)).toMatchObject({ ok: true });
    expect(native.watch).toHaveLength(1);
    expect(describeIntents(NOW).summary).toMatch(/^1 standing reminder:/);
  });
});
