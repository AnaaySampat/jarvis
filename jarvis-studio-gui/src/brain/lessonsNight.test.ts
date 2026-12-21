import { beforeEach, describe, expect, it, vi } from "vitest";
import { coreCall } from "./core";
import { exchangeLessons, lessonsSwitch } from "./lessonsNight";
import { failures, lessons, noteTool, operatorNotes, resetProof, type Lesson } from "./proof";

const proof = { app: "Clock", route: "groq/a", cause: "screen", code: "screen_stuck" };
const stuck = () => noteTool("phone_task", "unverified", { error: "incomplete", proof }, 1);

// Two failures in the same millisecond are one to the core (a repeated receipt).
let clock = 1_800_000_000_000;
beforeEach(() => {
  vi.spyOn(Date, "now").mockImplementation(() => ++clock);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => stored.set(k, v),
    removeItem: (k: string) => stored.delete(k),
  });
  resetProof();
});

describe("the nightly look at what failed", () => {
  it("is handed the failures as JARVIS is left, codes and names only", async () => {
    stuck();
    const call = vi.fn(async () => ({ enabled: true, proposed: [] }));
    await exchangeLessons(false, call);
    const [action, handed, active] = call.mock.calls[0] as unknown as string[];
    expect(action).toBe("sync");
    expect(JSON.parse(handed)).toEqual([
      { at: expect.any(Number), action: "phone_task", ...proof },
    ]);
    expect(JSON.parse(active)).toEqual([]);
  });

  it("hands its proposals back, and none of them acts by itself", async () => {
    stuck();
    stuck();
    // The night's call, as LessonsNight.kt makes it: the core asks and the core reads.
    const now = Date.now() + 1;
    expect(coreCall("proof.lessons_prompt", failures(), [], now)).not.toBeNull();
    const pick = { kind: "app_note", app: "Clock", action: "phone_task", route: "" };
    const answer = JSON.stringify([{ ...pick, issue: "needs_scroll" }]);
    const found = coreCall<Lesson[]>("proof.lessons_read", answer, failures(), [], now);
    expect(found).toHaveLength(1);
    const back = [{ ...found[0], state: "on" }, null, "x"];
    await exchangeLessons(true, async () => ({ enabled: true, proposed: back }));
    expect(lessons()).toEqual(found);
    expect(operatorNotes()).toEqual([]);
  });

  it("hands over at once when it's turned on, and says when the phone can't be read", async () => {
    const call = vi.fn(async (action: string) => ({ enabled: action !== "off", proposed: [] }));
    expect(await lessonsSwitch("on", call)).toBe(true);
    expect(call.mock.calls.map(([a]) => a)).toEqual(["on", "sync"]);
    expect(await lessonsSwitch("off", call)).toBe(false);
    expect(await lessonsSwitch("get", async () => null)).toBeNull();
    expect(await lessonsSwitch("get", () => Promise.reject(new Error("x")))).toBeNull();
  });
});
