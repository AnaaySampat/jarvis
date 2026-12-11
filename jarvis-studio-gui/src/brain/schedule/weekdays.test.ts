import { expect, it } from "vitest";
import { coreCall } from "../core";
import { DAY_NAMES, WEEKDAYS, dayCode, dayName } from "./weekdays";

it("is the core's list, in the same order", () => {
  expect(coreCall("schedule.weekdays")).toEqual({ codes: WEEKDAYS, names: DAY_NAMES });
});

it("reads getDay() numbers, Sunday being 0", () => {
  expect([dayCode(0), dayName(0)]).toEqual(["sun", "sunday"]);
  expect([dayCode(1), dayName(6)]).toEqual(["mon", "saturday"]);
});
