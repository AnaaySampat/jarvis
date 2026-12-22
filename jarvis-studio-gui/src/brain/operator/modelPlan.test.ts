import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  routes: [] as Array<{ provider: string; model: string; keyIndex: number }>,
  waits: new Map<string, number>(),
  synced: [] as Array<{ plan: unknown[]; place: string }>,
  benches: [] as unknown[],
}));

vi.mock("../routes", () => ({ usableRoutes: () => env.routes }));
vi.mock("../quota", () => ({
  readyIn: (r: { provider: string; model: string; keyIndex: number }) =>
    env.waits.get(`${r.provider}/${r.model}#${r.keyIndex}`) ?? 0,
}));
vi.mock("../platform", () => ({
  modelPlanSync: vi.fn(async (plan: unknown[], place: string) => {
    env.synced.push({ plan, place });
    return {
      ok: true,
      summary: "",
      routes: plan.length,
      usable: plan.length,
      benches: env.benches,
    };
  }),
}));
// The providers' real wire() shapes (gemini.ts authForKey, openaiCompat.ts), keyed by
// the config the test hands in.
vi.mock("../providers", () => ({
  providerFor: (cfg: BrainConfig, provider: string) => ({
    wire: async (r: { model: string; keyIndex: number }) => {
      if (provider === "gemini" || provider === "vertex") {
        const key = cfg.keys.gemini?.[r.keyIndex] ?? "";
        if (cfg.vertexServiceAccountJson)
          return {
            url: "https://aiplatform.googleapis.com/v1/x",
            headers: { Authorization: "Bearer ya29.minted" },
            model: r.model,
            format: "gemini",
          };
        return {
          url: `https://generativelanguage.googleapis.com/v1beta/models/${r.model}:generateContent`,
          headers: key.startsWith("ya29.")
            ? { Authorization: `Bearer ${key}` }
            : { "x-goog-api-key": key },
          model: r.model,
          format: "gemini",
        };
      }
      const keys = cfg.keys[provider as "groq"] ?? [];
      if (provider === "mistral") throw new Error("key missing");
      return {
        url: "https://api.groq.com/openai/v1/chat/completions",
        headers: { Authorization: `Bearer ${keys[r.keyIndex]}` },
        model: r.model,
        format: "openai",
        maxTokensField: "max_completion_tokens",
      };
    },
  }),
}));

import type { BrainConfig } from "../config";
import {
  KEEP_PLACE,
  KEY_PLACEHOLDER,
  briefingPlace,
  buildModelPlan,
  keyFingerprint,
  keylessHeaders,
  readyAt,
  secretFor,
  syncModelPlan,
} from "./modelPlan";

const cfg = (over: Partial<BrainConfig> = {}): BrainConfig =>
  ({
    tier: "gemini",
    keys: { gemini: ["AIza-one", "AIza-two"], groq: ["gsk-1"] },
    ...over,
  }) as BrainConfig;

beforeEach(() => {
  env.routes = [];
  env.waits.clear();
  env.synced = [];
  env.benches = [];
});

describe("model plan", () => {
  it("names the Keystore secret each provider's key lives in", () => {
    expect(secretFor("gemini")).toEqual({ secret: "geminiKey", list: "gemini" });
    expect(secretFor("vertex")).toEqual({ secret: "geminiKey", list: "gemini" });
    expect(secretFor("groq")?.secret).toBe("groqKey");
    expect(secretFor("nvidia")?.secret).toBe("nvidiaKey");
    expect(secretFor("tavily")).toBeNull();
  });

  it("fingerprints like ModelPlan.kt: first 16 hex of SHA-256", async () => {
    expect(await keyFingerprint("abc")).toBe("ba7816bf8f01cfea");
  });

  it("takes the key out of its one auth header, or drops the route", () => {
    expect(keylessHeaders("https://h/x", { Authorization: "Bearer k1" }, "k1")).toEqual({
      Authorization: `Bearer ${KEY_PLACEHOLDER}`,
    });
    expect(
      keylessHeaders("https://h/x", { "x-goog-api-key": "k1", "x-goog-user-project": "p" }, "k1"),
    ).toEqual({ "x-goog-api-key": KEY_PLACEHOLDER, "x-goog-user-project": "p" });
    // In the URL, in a second header, or not carried at all: not something to store.
    expect(keylessHeaders("https://h/x?key=k1", { Authorization: "Bearer k1" }, "k1")).toBeNull();
    expect(keylessHeaders("https://h/x", { Authorization: "Bearer k1", X: "k1" }, "k1")).toBeNull();
    expect(keylessHeaders("https://h/x", { Authorization: "Bearer other" }, "k1")).toBeNull();
    expect(keylessHeaders("https://h/x", {}, "")).toBeNull();
  });

  it("builds a plan with no key in it, best first, with the quota's waits", async () => {
    env.routes = [
      { provider: "gemini", model: "g", keyIndex: 1 },
      { provider: "groq", model: "q", keyIndex: 0 },
      { provider: "mistral", model: "m", keyIndex: 0 },
      { provider: "openrouter", model: "o", keyIndex: 0 },
    ];
    env.waits.set("groq/q#0", 30_000);
    const plan = await buildModelPlan(cfg(), 1_000);
    expect(plan.map((r) => r.provider)).toEqual(["gemini", "groq"]);
    expect(JSON.stringify(plan)).not.toMatch(/AIza|gsk-/);
    expect(plan[0]).toMatchObject({
      secret: "geminiKey",
      keyIndex: 1,
      headers: { "x-goog-api-key": KEY_PLACEHOLDER },
      fingerprint: await keyFingerprint("AIza-two"),
      readyAt: 0,
    });
    expect(plan[1]).toMatchObject({
      secret: "groqKey",
      maxTokensField: "max_completion_tokens",
      readyAt: 31_000,
    });
  });

  it("leaves Google out under a service account: its token is minted in the app", async () => {
    env.routes = [
      { provider: "vertex", model: "g", keyIndex: 0 },
      { provider: "groq", model: "q", keyIndex: 0 },
    ];
    const plan = await buildModelPlan(cfg({ tier: "vertex", vertexServiceAccountJson: "{}" }));
    expect(plan.map((r) => r.provider)).toEqual(["groq"]);
  });

  it("turns the quota's wait into a time the phone can hold to", () => {
    expect(readyAt(0, 5)).toBe(0);
    expect(readyAt(Number.NaN, 5)).toBe(0);
    expect(readyAt(10, 5)).toBe(15);
    expect(readyAt(Number.POSITIVE_INFINITY, 5)).toBe(5 + 24 * 60 * 60 * 1000);
  });

  it("sends a rounded place only while a briefing wants one", async () => {
    const units = () => ({ temp: "celsius", wind: "kmh" });
    const locate = vi.fn(async () => ({ lat: 19.07612, lon: 72.87766, place: "Mumbai" }));
    expect(await briefingPlace(cfg(), false, locate, units)).toBe("");
    expect(locate).not.toHaveBeenCalled();
    expect(JSON.parse(await briefingPlace(cfg(), true, locate, units))).toEqual({
      lat: 19.08,
      lon: 72.88,
      place: "Mumbai",
      tempUnit: "celsius",
      windUnit: "kmh",
    });
    // A failed lookup keeps whatever place the phone already has.
    expect(await briefingPlace(cfg(), true, async () => null, units)).toBe(KEEP_PLACE);
  });

  it("says when the phone's waits are in the quota table, and doesn't wait for ever", async () => {
    vi.resetModules();
    const fresh = await import("./modelPlan");
    env.routes = [{ provider: "groq", model: "q", keyIndex: 0 }];
    env.benches = [
      { provider: "groq", model: "q", keyIndex: 0, status: 429, detail: "", retryAfterMs: 2000 },
    ];
    const order: string[] = [];
    const capped = fresh.planHandedOver(20).then(() => order.push("gave up"));
    await capped;
    const known = fresh.planHandedOver(5000).then(() => order.push("known"));
    await fresh.syncModelPlan(cfg(), "", () => void order.push("benched"));
    await known;
    expect(order).toEqual(["gave up", "benched", "known"]);
  });

  it("syncs the plan and hands the phone's benches to the quota table", async () => {
    env.routes = [{ provider: "groq", model: "q", keyIndex: 0 }];
    env.benches = [
      { provider: "groq", model: "q", keyIndex: 0, status: 429, detail: "", retryAfterMs: 2000 },
    ];
    const benched: unknown[] = [];
    const state = await syncModelPlan(cfg(), "", (b) => void benched.push(b));
    expect(state?.usable).toBe(1);
    expect(env.synced).toHaveLength(1);
    expect(env.synced[0].place).toBe("");
    expect(benched).toEqual(env.benches);
  });
});
