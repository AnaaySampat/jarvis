import { expect, it } from "vitest";
import { placeProblems, readStep, stoppedAt, whyOff } from "./steps";

const LINES = ["Open Clock", "Tap “Add”", "Type into “Label”: your alarm label"];

it("reads the app's own step lines as words and buttons", () => {
  expect(readStep(LINES[1])).toEqual({ parts: ["Tap ", { key: "Add" }], sub: "" });
  expect(readStep(LINES[2])).toEqual({
    parts: ["Type into ", { key: "Label" }],
    sub: "Your alarm label, which I ask for each time",
  });
  expect(readStep("Tap the “row” row that says your search").parts).toEqual([
    "Tap the row with your search",
  ]);
});

it("finds the step a reason names, by number or by its own words", () => {
  expect(stoppedAt(LINES, "Step 2 (Tap “Add”) didn't work.")).toBe(1);
  expect(stoppedAt(LINES, "Tap “Add”: it isn't there")).toBe(1);
  expect(stoppedAt(LINES, "Type into “Label”: it isn't there")).toBe(2);
  expect(stoppedAt(LINES, "Step 9 broke")).toBe(-1);
  expect(stoppedAt(LINES, "The app was updated.")).toBe(-1);
  expect(whyOff(LINES, "Tap “Add”: it isn't there")).toBe("I stopped at step 2: it isn't there.");
  expect(whyOff(LINES, "Step 2 (Tap “Add”) didn't work.")).toBe("Step 2 (Tap “Add”) didn't work.");
  expect(whyOff(LINES, "")).toBe("");
});

it("puts each problem at its step, and keeps the rest for the page", () => {
  const { at, whole } = placeProblems(["Step 2: the tap wasn't clear.", "Nothing was recorded."]);
  expect(at.get(1)).toBe("The tap wasn't clear.");
  expect(whole).toEqual(["Nothing was recorded."]);
});
