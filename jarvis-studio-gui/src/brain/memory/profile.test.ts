import { describe, expect, it } from "vitest";
import { loadProfile, PERSONALITY_PRESETS, profilePrompt, saveProfile } from "./profile";
import { buildSystemPrompt } from "../requests/systemPrompt";

describe("About you and the personality", () => {
  it("saves cleaned text and quotes it into the system prompt as the user's words", () => {
    expect(profilePrompt(false)).toBe("");
    const res = saveProfile({
      about: "  I'm Asha.\r\n\r\n\r\nI'm vegetarian.  ",
      personality: PERSONALITY_PRESETS[1].text,
    });
    expect(res).toMatchObject({ ok: true, profile: { about: "I'm Asha.\n\nI'm vegetarian." } });
    expect(loadProfile().about).toBe("I'm Asha.\n\nI'm vegetarian.");

    const prompt = buildSystemPrompt({} as never, []);
    expect(prompt).toContain("PERSONALITY (written by the user");
    expect(prompt).toContain("ABOUT THE USER (written by the user)");
    expect(prompt).toContain(JSON.stringify({ text: "I'm Asha.\n\nI'm vegetarian." }));
    // Below the rules it can't override.
    expect(prompt.indexOf("PERSONALITY")).toBeGreaterThan(prompt.indexOf("TOOL POLICY"));
  });

  it("keeps About you out of a turn run for someone else", () => {
    saveProfile({ about: "My PIN hint is the dog's name.", personality: "Be brief." });
    const theirs = buildSystemPrompt({} as never, [], "none", false, true);
    expect(theirs).toContain("Be brief.");
    expect(theirs).not.toContain("dog's name");
  });

  it("clears when both are emptied", () => {
    expect(saveProfile({ about: " ", personality: "" }).summary).toMatch(/^Cleared/);
    expect(profilePrompt(false)).toBe("");
  });
});
