import { expect, it } from "vitest";
import { pieces, stepsOf, summaryOf } from "./tasks";

const AT = new Date(2026, 11, 23, 17, 10).toISOString();
const run = (more = {}) => ({
  id: "workflow:w1",
  source: "workflow",
  workflowId: "w1",
  goal: "Add an alarm for 7",
  status: "succeeded",
  verified: true,
  updatedAt: AT,
  items: [],
  ...more,
});
const phone = (more = {}) => ({
  id: "phone_w1_a_0",
  source: "phone",
  kind: "phone",
  nativeTaskId: "phone_w1_a_0",
  goal: "Open Clock and add an alarm",
  status: "succeeded",
  verified: true,
  updatedAt: AT,
  items: [],
  ...more,
});

it("puts a request and the phone task it started together, under the user's words", () => {
  const [one, ...rest] = pieces([run(), phone()]);
  expect(rest).toEqual([]);
  expect(one).toMatchObject({ goal: "Add an alarm for 7", said: true, state: "completed" });
  expect(one.main.id).toBe("phone_w1_a_0");
});

it("isn't done while what it started failed, and isn't over while that runs", () => {
  expect(pieces([run(), phone({ status: "failed", verified: false })])[0].state).toBe("failed");
  const [going] = pieces([run(), phone({ status: "running", verified: false })]);
  expect(going).toMatchObject({ active: true, state: "running" });
});

it("never calls a state it doesn't know done", () => {
  expect(pieces([phone({ status: "gone_missing", verified: false })])[0].state).not.toBe(
    "completed",
  );
});

it("leaves out a press of a button that worked, and names one that didn't", () => {
  expect(pieces([run({ goal: "set_volume" })])).toEqual([]);
  const [failed] = pieces([run({ goal: "set_volume", status: "failed", verified: false })]);
  expect(failed).toMatchObject({ said: false, state: "failed" });
  expect(failed.goal).not.toBe("set_volume");
});

it("says what each action said when no moves are known, and says nothing twice", () => {
  const [p] = pieces([run({ completed: ["Alarm set for 7:00."], summary: "Alarm set for 7:00." })]);
  expect(stepsOf(p)).toEqual([{ text: "Alarm set for 7:00.", state: "done" }]);
  expect(summaryOf(p)).toBe("");
});
