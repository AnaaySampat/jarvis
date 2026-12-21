import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainConfig } from "./config";
import type { KV } from "./memory/store";
import { recordDiscovered, setRankerStorage } from "./modelRanker";
import { setCatalog, setCatalogStorage } from "./providers/catalog";
import { GEMINI_DEFAULT } from "./resolveConfig";
import * as quota from "./quota";
import { restingFor, routesFor } from "./routes";
import { noteTool, resetProof } from "./proof";

vi.mock("./core", async (original) => (await import("./proof.fake")).withFakeProof(original));

function memKV(): KV {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
  };
}

function cfg(overrides: Partial<BrainConfig> = {}): BrainConfig {
  return {
    tier: "groq",
    model: "openai/gpt-oss-120b",
    autoModel: true,
    keys: { groq: ["test-key"] },
    autoSwitchModels: false,
    ...overrides,
  };
}

describe("Auto model routes", () => {
  it("uses the dumb Groq route only for simple turns", () => {
    expect(routesFor(cfg(), "dumb")[0]).toMatchObject({
      provider: "groq",
      model: "openai/gpt-oss-20b",
    });
  });

  it("uses the strongest available Groq route for smart and very-smart turns", () => {
    expect(routesFor(cfg(), "smart")[0]?.model).toBe("openai/gpt-oss-120b");
    expect(routesFor(cfg(), "very-smart")[0]?.model).toBe("openai/gpt-oss-120b");
  });

  it("does not override an explicitly selected model", () => {
    const manual = cfg({ autoModel: false, model: "openai/gpt-oss-20b" });
    expect(routesFor(manual, "very-smart")[0]?.model).toBe("openai/gpt-oss-20b");
  });

  it("will not route a manually supplied image id through chat", () => {
    const unsafe = cfg({
      tier: "gemini",
      model: "gemini-2.5-flash-image",
      autoModel: false,
      keys: { gemini: ["test-key"] },
    });
    expect(routesFor(unsafe, "smart")[0]?.model).toBe(GEMINI_DEFAULT);
  });
});

describe("Provider scope", () => {
  const both = (overrides: Partial<BrainConfig> = {}) =>
    cfg({
      tier: "groq",
      keys: { groq: ["g"], gemini: ["a"], openrouter: ["o"] },
      autoSwitchModels: true,
      ...overrides,
    });
  const providers = (c: BrainConfig) => [...new Set(routesFor(c, "smart").map((r) => r.provider))];

  beforeEach(() => {
    setRankerStorage(memKV());
    setCatalogStorage(memKV());
    setCatalog({ openrouter: ["qwen/qwen3.8-27b:free"] });
  });

  it("Auto on one provider with fallback off never leaves that provider", () => {
    expect(
      providers(both({ providerScope: "gemini", tier: "gemini", autoSwitchModels: false })),
    ).toEqual(["gemini"]);
  });

  it("Auto on one provider leads with it, then falls back when allowed", () => {
    const p = providers(both({ providerScope: "gemini", tier: "gemini" }));
    expect(p[0]).toBe("gemini");
    expect(p).toContain("groq");
  });

  it("a pooled provider can be the chosen one", () => {
    const routes = routesFor(
      both({ providerScope: "openrouter", autoSwitchModels: false }),
      "smart",
    );
    expect(routes.map((r) => r.provider)).toEqual(["openrouter"]);
    expect(routes[0]?.model).toBe("qwen/qwen3.8-27b:free");
  });

  it("Auto on Auto ignores the fallback switch — there is no choice to pin", () => {
    const p = providers(both({ providerScope: "auto", autoSwitchModels: false }));
    expect(p).toEqual(expect.arrayContaining(["groq", "gemini", "openrouter"]));
  });

  it("a picked model on a provider falls back to that provider's others first", () => {
    const r = routesFor(
      both({ providerScope: "groq", autoModel: false, model: "llama-3.3-70b-versatile" }),
      "smart",
    );
    expect(r[0]).toMatchObject({ provider: "groq", model: "llama-3.3-70b-versatile" });
    expect(r[1]?.provider).toBe("groq");
  });
});

describe("restingFor (Blip's resting badge)", () => {
  beforeEach(() => {
    setRankerStorage(memKV());
    setCatalogStorage(memKV());
    quota.setStorage(memKV());
    quota.reset();
  });

  it("is null while any route can answer, and the soonest return once all rest", () => {
    const c = cfg({ autoModel: false, model: "openai/gpt-oss-20b" });
    const routes = routesFor(c);
    expect(routes.length).toBeGreaterThan(0);
    expect(restingFor(c)).toBeNull();
    routes.slice(1).forEach((r) => quota.bench(r, { durationMs: 600_000 }));
    if (routes.length > 1) expect(restingFor(c)).toBeNull();
    quota.bench(routes[0]!, { durationMs: 120_000 });
    const left = restingFor(c);
    expect(left).toBeGreaterThan(100_000);
    expect(left).toBeLessThanOrEqual(120_000);
  });
});

describe("models that kept getting it wrong on this phone", () => {
  const all = () =>
    cfg({
      tier: "groq",
      keys: { groq: ["g1", "g2"], openrouter: ["o"] },
      autoSwitchModels: true,
      providerScope: "auto",
    });
  const ids = (c: BrainConfig, goal?: string) => [
    ...new Set(routesFor(c, "dumb", false, goal).map((r) => `${r.provider}/${r.model}`)),
  ];

  beforeEach(() => {
    resetProof();
    setRankerStorage(memKV());
    setCatalogStorage(memKV());
    setCatalog({ openrouter: ["qwen/qwen3.8-27b:free"] });
    recordDiscovered({
      groq: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
      openrouter: ["qwen/qwen3.8-27b:free"],
    });
  });

  it("go behind the other ranked ones for phone tasks, with every key, and none is dropped", () => {
    const before = ids(all(), "open Clock");
    const worst = before[0]!;
    const proof = { app: "Clock", route: worst, cause: "model", code: "gave_up" };
    for (let i = 0; i < 5; i++)
      noteTool("phone_task", "unverified", { error: "incomplete", proof }, 1);
    const after = ids(all(), "open Clock");
    expect(after[0]).not.toBe(worst);
    expect([...after].sort()).toEqual([...before].sort());
    // A chat turn asks the same models for something else, so its order stays.
    expect(ids(all())).toEqual(before);
    // Rule 13: a pooled provider is still only the tail.
    expect(after.at(-1)).toBe("openrouter/qwen/qwen3.8-27b:free");
    const keys = routesFor(all(), "dumb", false, "open Clock").map((r) => r.keyIndex);
    expect(keys.slice(0, 2)).toEqual([0, 1]);
  });

  it("stay first when the user picked them", () => {
    const pinned = cfg({ autoModel: false, model: "openai/gpt-oss-120b", autoSwitchModels: true });
    const proof = { app: "", route: "groq/openai/gpt-oss-120b", cause: "model", code: "" };
    for (let i = 0; i < 6; i++)
      noteTool("phone_task", "unverified", { error: "incomplete", proof }, 1);
    expect(ids(pinned, "open Clock")[0]).toBe("groq/openai/gpt-oss-120b");
  });
});
