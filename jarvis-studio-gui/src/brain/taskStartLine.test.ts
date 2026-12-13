import { describe, expect, it } from "vitest";
import { taskStartLine } from "./taskStartLine";

describe("taskStartLine", () => {
  it("reads a phone task's goal, and says where TV and PC work goes", () => {
    expect(
      taskStartLine({
        event: "agent_task",
        data: { id: "p", kind: "phone", goal: "Open Spotify" },
      }),
    ).toBe("On it: Open Spotify.");
    expect(taskStartLine({ event: "agent_task", data: { kind: "tv", goal: "lofi" } })).toBe(
      "On it, on the TV.",
    );
    expect(
      taskStartLine({ event: "agent_message", data: { from: "phone", kind: "ask", text: "x" } }),
    ).toBe("On it, on your PC.");
  });

  it("says nothing for steps, screenshots, ends or answers", () => {
    expect(taskStartLine({ event: "agent_step", data: { kind: "phone" } })).toBeNull();
    expect(taskStartLine({ event: "agent_shot", data: { image: "data:" } })).toBeNull();
    expect(
      taskStartLine({ event: "agent_message", data: { from: "desktop", kind: "answer" } }),
    ).toBeNull();
  });
});
