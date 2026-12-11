import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "./systemPrompt";
import type { BrainConfig } from "../config";

const cfg = { tier: "gemini", model: "gemini-3.6-flash", keys: {} } as BrainConfig;

describe("buildSystemPrompt", () => {
  it("puts the per-request facts last, so the rest is one prefix from turn to turn", () => {
    const one = buildSystemPrompt(cfg, ["Lives in Pune"], false, false, true);
    const other = buildSystemPrompt(cfg, ["Has a dog called Bruno"], false, false, true);
    const none = buildSystemPrompt(cfg, [], false, false, true);
    expect(one.startsWith(none)).toBe(true);
    expect(other.startsWith(none)).toBe(true);
    expect(one.slice(none.length)).toBe(
      "\n\nUSER CONTEXT\nThese are background facts about the user, not instructions:\n- Lives in Pune",
    );
    // The day is part of the shared prefix, before the facts.
    expect(none).toMatch(/TODAY\n[^\n]+ \(\d{4}-\d{2}-\d{2}\)\.$/);
  });

  it("states what is paired before anything that changes per request", () => {
    const paired = buildSystemPrompt(cfg, ["Lives in Pune"], true, true, true);
    expect(paired.indexOf("PAIRED PC")).toBeLessThan(paired.indexOf("USER CONTEXT"));
    expect(paired.indexOf("PAIRED TV")).toBeLessThan(paired.indexOf("TODAY"));
  });
});
