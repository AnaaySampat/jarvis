import { describe, expect, it } from "vitest";
import { CoreError, coreCall, coreLoadFailure, coreReady, initCore, unloadCoreForTest } from "./core";

describe("Rust core bridge", () => {
  it("is loaded by the test setup, as main.jsx loads it before rendering", () => {
    expect(coreReady()).toBe(true);
    expect(coreCall<string>("core.version")).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("remembers why the startup load failed, so the app can say so", async () => {
    expect(coreLoadFailure()).toBeNull();
    const restore = unloadCoreForTest();
    try {
      await expect(initCore(new Uint8Array([0, 1, 2, 3]))).rejects.toThrow();
      expect(coreLoadFailure()).toBeTruthy();
    } finally {
      restore();
    }
    expect(coreLoadFailure()).toBeNull();
  });

  it("passes arguments and answers as JSON", () => {
    expect(coreCall("policy.model_class_for", "gemini-2.5-pro")).toBe("very-smart");
  });

  it("reports unknown operations and bad arguments as CoreError", () => {
    expect(() => coreCall("policy.nope")).toThrow(CoreError);
    expect(() => coreCall("policy.nope")).toThrow("unknown operation: policy.nope");
    expect(() => coreCall("policy.model_class_for", 42)).toThrow(/bad arguments/);
  });

  it("round-trips plain data", () => {
    const data = { a: [1, 2.5, -3], b: 'héllo 👋\n\t"q"', c: null, d: true, e: {} };
    expect(coreCall("core.echo", data)).toEqual(data);
  });

  it("carries any text, sending a lone surrogate (half an emoji) as U+FFFD", () => {
    const half = "😀".slice(0, 1);
    expect(coreCall("core.echo", `a${half}b`)).toBe("a\ufffdb");
    expect(coreCall("core.echo", `${half}${half}`)).toBe("\ufffd\ufffd");
    expect(coreCall("core.echo", `\\${half}`)).toBe("\\\ufffd");
    // A backslash followed by the TEXT "ud83d" is not a surrogate.
    expect(coreCall("core.echo", "\\ud83d")).toBe("\\ud83d");
    expect(coreCall("core.echo", "\\\\ud83d")).toBe("\\\\ud83d");
    expect(coreCall("policy.task_model_class", "héllo 👋 " + "é".repeat(700))).toBe("very-smart");
  });

  it("handles many calls and large payloads without leaking or detaching memory", () => {
    const big = "word ".repeat(200_000);
    for (let i = 0; i < 50; i++)
      expect(coreCall("policy.task_model_class", big)).toBe("very-smart");
    for (let i = 0; i < 5000; i++) coreCall("policy.model_class_for", `m-${i}`);
  });
});
