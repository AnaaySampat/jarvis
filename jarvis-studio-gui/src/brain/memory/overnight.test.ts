import { beforeEach, describe, expect, it, vi } from "vitest";

// A localStorage the KVs pick up at import, so each test can start empty.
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

// OvernightDigest.kt: what it was armed with, and what it hands back.
const native = vi.hoisted(() => ({
  arms: [] as Array<Record<string, unknown>>,
  armed: "",
  outcome: null as Record<string, unknown> | null,
}));
vi.mock("../platform", () => ({
  digestArm: vi.fn(async (arm: Record<string, unknown>) => {
    native.arms.push(arm);
    native.armed = arm.user ? String(arm.token) : "";
    return { ok: true, summary: "ok" };
  }),
  digestTake: vi.fn(async () => {
    const outcome = native.outcome;
    native.outcome = null;
    return { armed: native.armed, outcome };
  }),
}));
const benched = vi.hoisted(() => [] as unknown[]);
vi.mock("../ask", () => ({ benchFromNative: (b: unknown) => void benched.push(b) }));

import { createStore } from "./store";
import { digestDue, prepareDigest, runDigest, setDigestEnabled } from "./digest";
import { armOvernight, collectOvernight, overnightNight } from "./overnight";

const memory = createStore();
/** Routes the phone can call with its own keys (the model-plan sync's `usable`). */
const cfg = 1;
const evening = new Date(2026, 11, 1, 22, 0);
const morning = new Date(2026, 11, 2, 8, 0);
const lastArm = () => native.arms[native.arms.length - 1];
const finish = (state: string, reply = "") => {
  native.outcome = {
    token: lastArm().token,
    night: lastArm().night,
    state,
    reply,
    error: "",
    at: 0,
    benches: [],
  };
};

beforeEach(async () => {
  stored.clear();
  native.arms = [];
  native.armed = "";
  native.outcome = null;
  benched.length = 0;
  await memory.forget("everything");
  await memory.clearConversation();
  setDigestEnabled(true);
});

describe("overnight memory digest", () => {
  it("arms tomorrow's 02:00–06:00 with the in-app prompt, once per change", async () => {
    await memory.appendTurn({ role: "user", content: "my sister Priya visits next week" });
    expect(await armOvernight(memory, cfg, false, evening)).toBe("armed");
    const arm = lastArm();
    expect(arm.night).toBe("2026-12-02");
    expect([arm.start, arm.end]).toEqual([
      new Date(2026, 11, 2, 2).getTime(),
      new Date(2026, 11, 2, 6).getTime(),
    ]);
    expect(arm.user).toBe((await prepareDigest(memory)).user);
    // No key travels with the job: the phone uses its own plan and Keystore.
    expect(Object.keys(arm).sort()).toEqual(["end", "night", "start", "system", "token", "user"]);
    // The prompt went to the phone; the app keeps only the hashes.
    const kept = stored.get("jarvis.android.digest.pending.v1") ?? "";
    expect(Object.keys(JSON.parse(kept)).sort()).toEqual(["hashes", "night", "read", "token"]);
    // Nothing changed and native still holds it: no second arm.
    expect(await armOvernight(memory, cfg, true, evening)).toBe("same");
    // The phone no longer holds it (it ran, or its file was lost): arm again.
    expect(await armOvernight(memory, cfg, false, evening)).toBe("armed");
    expect(native.arms).toHaveLength(2);
  });

  it("applies the night's reply on the next open, with no model call of its own", async () => {
    await memory.appendTurn({ role: "user", content: "my sister Priya visits next week" });
    await armOvernight(memory, cfg, false, evening);
    finish("done", '{"facts": ["My sister\'s name is Priya"]}');
    const got = await collectOvernight(memory);
    expect(got.result?.added).toEqual(["My sister's name is Priya"]);
    expect((await memory.listFacts()).map((f) => f.text)).toContain("My sister's name is Priya");
    // The night is done, and the messages it read aren't read again.
    expect(digestDue(morning, overnightNight())).toBe(false);
    expect((await prepareDigest(memory)).read).toBe(0);
    // And there's nothing left to arm: the next step back cancels.
    expect(await armOvernight(memory, cfg, false, morning)).toBe("cancelled");
  });

  it("leaves the night to the job while it can still run, then the app takes over", async () => {
    await memory.appendTurn({ role: "user", content: "I'm vegetarian" });
    const late = new Date(2026, 11, 2, 1, 0);
    await armOvernight(memory, cfg, false, late);
    expect(lastArm().night).toBe("2026-12-02");
    expect(digestDue(new Date(2026, 11, 2, 4, 0), overnightNight())).toBe(false);
    // The phone wasn't charging: the window closed with no call.
    finish("missed");
    expect((await collectOvernight(memory)).result).toBeNull();
    expect(overnightNight()).toBeNull();
    expect(digestDue(morning, overnightNight())).toBe(true);
    const res = await runDigest(memory, async () => '{"facts": ["I am vegetarian"]}', morning);
    expect(res.added).toEqual(["I am vegetarian"]);
  });

  it("feeds the job's rate limits back to the shared quota table", async () => {
    await memory.appendTurn({ role: "user", content: "I'm vegetarian" });
    await armOvernight(memory, cfg, false, evening);
    finish("failed");
    (native.outcome as { benches: unknown[] }).benches = [
      { provider: "gemini", model: "m", keyIndex: 0, status: 429, detail: "", retryAfterMs: null },
    ];
    await collectOvernight(memory);
    expect(benched).toHaveLength(1);
  });

  it("cancels when the phone has no route with a key", async () => {
    await memory.appendTurn({ role: "user", content: "I'm vegetarian" });
    expect(await armOvernight(memory, cfg, false, evening)).toBe("armed");
    expect(await armOvernight(memory, 0, true, evening)).toBe("cancelled");
    expect(lastArm().user).toBe("");
  });

  it("cancels when switched off or nothing is new", async () => {
    expect(await armOvernight(memory, cfg, false, evening)).toBe("cancelled");
    await memory.appendTurn({ role: "user", content: "I'm vegetarian" });
    expect(await armOvernight(memory, cfg, false, evening)).toBe("armed");
    setDigestEnabled(false);
    expect(await armOvernight(memory, cfg, true, evening)).toBe("cancelled");
    expect(lastArm().user).toBe("");
    expect(overnightNight()).toBeNull();
  });
});
