import { beforeEach, describe, expect, it, vi } from "vitest";

const fetched: Array<{ url: string; init: RequestInit }> = [];
let device = true;
let fail = false;
vi.mock("../tools/httpClient", () => ({
  inTauri: () => device,
  resilientFetch: async (url: string, init: RequestInit) => {
    fetched.push({ url, init });
    if (fail) throw new Error("offline");
    return new Response(null, { status: 404 });
  },
}));

import { markWarm, preconnect, resetPreconnect, warmRoutes } from "./preconnect";
import * as quota from "../quota";
import type { BrainConfig } from "../config";
import type { KV } from "../memory/store";

const kv = (): KV => {
  const mem = new Map<string, string>();
  return {
    get: (k) => mem.get(k) ?? null,
    set: (k, v) => void mem.set(k, v),
    remove: (k) => void mem.delete(k),
  };
};

const cfg: BrainConfig = {
  tier: "gemini",
  model: "gemini-3.6-flash",
  keys: { gemini: ["secret-g"], groq: ["secret-q"] },
};

describe("preconnect", () => {
  beforeEach(() => {
    quota.setStorage(kv());
    quota.reset();
    resetPreconnect();
    fetched.length = 0;
    device = true;
    fail = false;
  });

  it("opens the head route's host and the next one's, sending nothing but a HEAD", async () => {
    expect(preconnect(cfg, 0)).toEqual([
      "https://generativelanguage.googleapis.com",
      "https://api.groq.com",
    ]);
    await Promise.resolve();
    expect(fetched.map((f) => f.url)).toEqual([
      "https://generativelanguage.googleapis.com/",
      "https://api.groq.com/",
    ]);
    for (const { init } of fetched) {
      expect(init.method).toBe("HEAD");
      // No key, no body: a warm-up spends no quota.
      expect(init.headers).toBeUndefined();
      expect(init.body).toBeUndefined();
    }
  });

  it("skips a host warmed moments ago, and warms it again once the pool would have let it go", () => {
    preconnect(cfg, 0);
    expect(preconnect(cfg, 10_000)).toEqual([]);
    expect(preconnect(cfg, 50_000)).toHaveLength(2);
  });

  it("leaves a benched route's host for the routes that will actually be asked", () => {
    const g = { provider: "gemini", keyIndex: 0 };
    for (const model of ["gemini-3.6-flash", "gemini-3.5-flash"])
      quota.bench({ ...g, model }, { durationMs: quota.HOUR, quotaSignal: false });
    expect(preconnect(cfg, 0)[0]).toBe("https://api.groq.com");
  });

  it("does nothing outside the app, and tries again after a failed warm-up", async () => {
    device = false;
    expect(preconnect(cfg, 0)).toEqual([]);
    device = true;
    fail = true;
    expect(preconnect(cfg, 0)).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 0));
    expect(preconnect(cfg, 1_000)).toHaveLength(2);
  });

  it("uses the Vertex region's own host", () => {
    const vertex: BrainConfig = {
      tier: "vertex",
      model: "gemini-3.5-flash",
      keys: {},
      vertexServiceAccountJson: "{}",
      vertexRegion: "us-central1",
    };
    expect(preconnect(vertex, 0)).toEqual(["https://us-central1-aiplatform.googleapis.com"]);
  });
});

describe("warmRoutes (the ladder, as a round's first request goes out)", () => {
  beforeEach(() => {
    resetPreconnect();
    fetched.length = 0;
    device = true;
    fail = false;
  });
  const route = (provider: string, model: string) => ({ provider, model, keyIndex: 0 });

  it("opens the next host in line, not the one the request just went to", () => {
    const head = route("gemini", "gemini-3.6-flash");
    markWarm(cfg, head, 0);
    const next = [head, route("gemini", "gemini-3.5-flash"), route("groq", "openai/gpt-oss-120b")];
    expect(warmRoutes(cfg, next, 2, 100)).toEqual(["https://api.groq.com"]);
    expect(fetched.map((f) => f.url)).toEqual(["https://api.groq.com/"]);
  });

  it("does nothing when every route left is on the host already in use", () => {
    const head = route("gemini", "gemini-3.6-flash");
    markWarm(cfg, head, 0);
    expect(warmRoutes(cfg, [head, route("gemini", "gemini-3.5-flash")], 2, 100)).toEqual([]);
    expect(fetched).toEqual([]);
  });
});
