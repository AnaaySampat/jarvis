import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomePet from "./HomePet";

let view;
const after = (ms) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const show = (props) =>
  act(async () => {
    const pet = <HomePet messages={[]} {...props} />;
    if (view) view.update(pet);
    else view = create(pet);
  });
const blip = () => view.root.findByType("button");
const still = () => blip().props.className.includes("blip--still");

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 23, 14, 0) });
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  // Reduced motion: no idle acts of its own, so only the resting shows.
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});
afterEach(async () => {
  await act(async () => view.unmount());
  view = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Blip at rest", () => {
  it("holds still once nothing has happened for a while, and moves again when touched", async () => {
    await show({ status: "idle" });
    await after(4000);
    expect(still()).toBe(false);
    await after(8000);
    expect(still()).toBe(true);
    await act(async () => blip().props.onClick());
    expect(still()).toBe(false);
  });

  it("keeps moving while JARVIS is doing something, and stops under a page", async () => {
    await show({ status: "thinking" });
    await after(60_000);
    expect(still()).toBe(false);
    await show({ status: "thinking", paused: true });
    expect(still()).toBe(true);
  });
});
