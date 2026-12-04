import { describe, expect, it, vi } from "vitest";

// main.jsx imports the whole app, THEN loads the Rust core (src/brain/core.ts) and
// renders. A module that called into the core while being imported would throw
// before the app could render, on every launch.
describe("startup order", () => {
  it("no brain or hook module calls into the Rust core while being imported", async () => {
    // A reset registry re-evaluates every module, as at launch, with the core unloaded.
    vi.resetModules();
    const core = await import("./brain/core");
    const reload = core.unloadCoreForTest();
    try {
      expect(core.coreReady()).toBe(false);
      await import("./brain/index");
      await import("./hooks/useBrain.js");
      await import("./hooks/useChatActivity.js");
      await import("./hooks/taskCenter.js");
      await import("./hooks/workflowTasks");
      await import("./brain/remote/pc");
      await import("./brain/remote/tv");
      await import("./brain/schedule/routines");
      await import("./gestures/engine");
    } finally {
      reload();
      vi.resetModules();
    }
    // Re-importing the whole app takes ~3 s alone and passed Vitest's 5 s default in a
    // full parallel run on a laptop.
  }, 30_000);
});
