import { describe, expect, it } from "vitest";
import { agentsFor, mention, pcState, routeFor } from "./agents";

describe("mention", () => {
  it("picks the agent an @handle or a spoken name gives, and drops it", () => {
    expect(mention("@files what's in my downloads")).toEqual({
      agent: "files",
      rest: "what's in my downloads",
    });
    expect(mention("open github @browser")).toEqual({ agent: "browser", rest: "open github" });
    expect(mention("tell the desktop agent to open notepad")).toEqual({
      agent: "desktop",
      rest: "open notepad",
    });
    expect(mention("Research agent, budget phones")).toEqual({
      agent: "research",
      rest: "budget phones",
    });
  });

  it("ignores addresses, unknown names and a bare handle", () => {
    for (const t of ["mail me at a@b.com", "@nobody hi", "@files", "my travel agent called"]) {
      expect(mention(t)).toEqual({ agent: "", rest: t });
    }
  });
});

describe("routeFor", () => {
  it("sends PC agents to a connected PC and keeps research on the phone even then", () => {
    expect(routeFor("desktop", "online")).toEqual({ pc: "computer" });
    expect(routeFor("browser", "online")).toEqual({ pc: "browser" });
    expect(routeFor("research", "online")).toEqual(routeFor("research", "none"));
    expect(routeFor("research", "none")).toMatchObject({
      groups: ["web"], // reads the sources itself (read_webpage)
      context: expect.stringMatching(/RESEARCH/),
      maxToolRounds: 10,
      informationOnly: true,
    });
    expect(routeFor("scheduling", "none")).toMatchObject({ groups: ["planner"] });
    expect(routeFor("auto", "online")).toBeNull();
    expect(routeFor("", "online")).toBeNull();
  });

  // Live: "search on the browser what MrBeast's latest video was" went to the Browser
  // agent on a PC that wasn't connected. A PC that can't take work gets nothing.
  it("runs a PC agent on the phone while the PC is off or unpaired", () => {
    const browser = routeFor("browser", "offline");
    expect(browser).not.toHaveProperty("pc");
    expect(browser).toMatchObject({
      groups: ["web"],
      context: expect.stringMatching(
        /BROWSER \(PC NOT AVAILABLE\)[\s\S]*isn't connected[\s\S]*web_search/,
      ),
    });
    const desktop = routeFor("desktop", "offline");
    expect(desktop).not.toHaveProperty("pc");
    expect(desktop).toMatchObject({ context: expect.stringMatching(/wake_pc/) });
    // Nothing to wake without a pairing.
    expect(routeFor("browser", "none")).toMatchObject({
      context: expect.stringMatching(/no PC is paired/),
    });
    expect(routeFor("desktop", "none")).not.toMatchObject({
      context: expect.stringMatching(/wake_pc/),
    });
  });

  it("reads the PC's state from the brain's link", () => {
    expect(pcState(null)).toBe("none");
    expect(pcState(undefined)).toBe("none");
    expect(pcState({ online: () => false })).toBe("offline");
    expect(pcState({ online: () => true })).toBe("online");
    expect(pcState({})).toBe("online"); // a link that can't tell
  });

  it("shows the PC's agents only while a PC is paired", () => {
    expect(agentsFor(false).map((a) => a.id)).not.toContain("desktop");
    expect(agentsFor(true).map((a) => a.id)).toContain("desktop");
  });
});
