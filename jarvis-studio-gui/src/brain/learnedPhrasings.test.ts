import { describe, expect, it } from "vitest";
import {
  CONFIRMATIONS,
  confirmPhrasing,
  confirmedPhrasings,
  forgetPhrasing,
  learnFrom,
  listPhrasings,
} from "./learnedPhrasings";
import { directCommand } from "./directCommands";
import type { ToolResult } from "./types";

const fakeStore = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};

const ran = (name: string, args: Record<string, unknown>, extra: Partial<ToolResult> = {}) =>
  ({ ok: true, summary: "Done.", call: { name, args }, ...extra }) as ToolResult;

describe("learned phrasings", () => {
  it("runs a phrasing directly once the model answered it the same way twice", () => {
    const s = fakeStore();
    const off = ran("device_control", { action: "flashlight_off" });
    expect(learnFrom("kill the torch", [off], "", 1, s)).toMatchObject({ seen: 1 });
    expect(confirmedPhrasings(s)).toEqual([]);
    expect(learnFrom("Kill the torch please", [off], "", 2, s)).toMatchObject({
      phrase: "kill torch",
      seen: CONFIRMATIONS,
    });
    const learned = confirmedPhrasings(s);
    expect(directCommand("kill the torch", { learned })).toMatchObject({
      name: "device_control",
      args: { action: "flashlight_off" },
    });
    // Not yet another phrasing.
    expect(directCommand("kill the dnd", { learned })).toBeUndefined();
  });

  it("runs a phrasing directly after one answer when the user says to remember it", () => {
    const s = fakeStore();
    const off = ran("device_control", { action: "flashlight_off" });
    const noted = learnFrom("kill the torch", [off], "", 1, s)!;
    expect(confirmPhrasing(noted, s)).toBe(true);
    expect(directCommand("kill the torch", { learned: confirmedPhrasings(s) })).toMatchObject({
      args: { action: "flashlight_off" },
    });
    // Once more counts nothing extra.
    expect(confirmPhrasing(noted, s)).toBe(true);
    expect(listPhrasings(s)).toMatchObject([{ seen: CONFIRMATIONS }]);
  });

  it("won't remember a phrasing forgotten, or answered another way, since its chip", () => {
    const s = fakeStore();
    const noted = learnFrom(
      "lumos",
      [ran("device_control", { action: "flashlight_on" })],
      "",
      1,
      s,
    )!;
    learnFrom("lumos", [ran("device_control", { action: "dnd_on" })], "", 2, s);
    expect(confirmPhrasing(noted, s)).toBe(false);
    expect(confirmedPhrasings(s)).toEqual([]);
    forgetPhrasing("lumos", s);
    expect(confirmPhrasing({ ...noted, args: { action: "dnd_on" } }, s)).toBe(false);
  });

  it("starts over when the model answers the same words another way", () => {
    const s = fakeStore();
    learnFrom("lumos", [ran("device_control", { action: "flashlight_on" })], "", 1, s);
    learnFrom("lumos", [ran("device_control", { action: "dnd_on" })], "", 2, s);
    expect(listPhrasings(s)).toMatchObject([
      { phrase: "lumos", seen: 1, args: { action: "dnd_on" } },
    ]);
  });

  it("counts a value command by its words, reading the value from each request", () => {
    const s = fakeStore();
    learnFrom("pop a 5 min timer on", [ran("set_timer", { seconds: 300 })], "", 1, s);
    learnFrom("pop a 10 min timer on", [ran("set_timer", { seconds: 600 })], "", 2, s);
    expect(directCommand("pop a 3 min timer on", { learned: confirmedPhrasings(s) })).toMatchObject(
      { name: "set_timer", args: { seconds: 180 } },
    );
  });

  it("learns only from one call that ran, and nothing the core refuses", () => {
    const s = fakeStore();
    const on = ran("device_control", { action: "flashlight_on" });
    expect(learnFrom("lumos", [], "", 1, s)).toBeUndefined();
    expect(learnFrom("lumos", [on, on], "", 1, s)).toBeUndefined();
    expect(
      learnFrom("lumos", [{ ...on, ok: false, summary: "No torch." }], "", 1, s),
    ).toBeUndefined();
    expect(
      learnFrom(
        "lumos",
        [{ ...on, ok: true, result: { status: "blocked" } } as ToolResult],
        "",
        1,
        s,
      ),
    ).toBeUndefined();
    expect(learnFrom("lumos", [on], "Torch or Do Not Disturb?", 1, s)).toBeUndefined();
    expect(learnFrom("turn it on", [on], "", 1, s)).toBeUndefined();
    expect(
      learnFrom("ring mum", [ran("call_contact", { to: "mum", app: "phone" })], "", 1, s),
    ).toBeUndefined();
    expect(listPhrasings(s)).toEqual([]);
    // A Clock intent is sent, never confirmed: still the model's reading of the words.
    const alarm = ran("set_alarm", { hour: 6, minute: 0 }, {
      ok: false,
      result: { status: "unverified" },
    } as Partial<ToolResult>);
    expect(learnFrom("get me up at 6 am", [alarm], "", 1, s)).toMatchObject({
      phrase: "get at # #",
    });
  });

  it("forgets a phrasing", () => {
    const s = fakeStore();
    const off = ran("device_control", { action: "flashlight_off" });
    learnFrom("kill the torch", [off], "", 1, s);
    learnFrom("kill the torch", [off], "", 2, s);
    forgetPhrasing("kill torch", s);
    expect(listPhrasings(s)).toEqual([]);
  });
});
