import { describe, expect, it } from "vitest";
import { validateToolCall } from "./validation";
import type { ToolDeclaration } from "../types";

const palette: ToolDeclaration[] = [
  {
    name: "set_volume",
    description: "",
    parameters: {
      type: "object",
      properties: { level: { type: "integer", description: "", minimum: 0, maximum: 100 } },
      required: ["level"],
    },
  },
];
const call = (args: unknown) =>
  validateToolCall({ id: "1", name: "set_volume", args: args as Record<string, unknown> }, palette);

describe("validateToolCall across the JSON boundary", () => {
  it("accepts a plain call", () => expect(call({ level: 5 })).toBeNull());
  it.each([NaN, Infinity, undefined, () => 1, 10n, new Date(), "5", 2.5])(
    "rejects a level JSON cannot represent or that is not an integer: %s",
    (level) => expect(call({ level })?.summary).toContain("level must be integer."),
  );
  it("an explicit undefined still counts as present", () =>
    expect(call({ level: undefined })?.summary).not.toContain("is required."));
  it("rejects arguments that are not a plain object", () => {
    for (const args of [null, [1], new Map(), new (class A {})()])
      expect(call(args)?.summary).toContain("Arguments must be an object.");
  });
  it("lists errors in the argument order", () => {
    const summary = call({ b: 1, a: 2, level: 500 })!.summary;
    expect(summary.indexOf("b is not")).toBeLessThan(summary.indexOf("a is not"));
    expect(summary.indexOf("a is not")).toBeLessThan(summary.indexOf("level must be between"));
  });
});
