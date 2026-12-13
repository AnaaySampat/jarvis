import { beforeEach, expect, it } from "vitest";
import {
  clearIntentLog,
  INTENT_LOG_KEY,
  intentEntries,
  intentSummary,
  recordIntent,
} from "./intentLog";

const DAY = 24 * 60 * 60 * 1000;
const mem = new Map<string, string>();
const s = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
beforeEach(() => mem.clear());

it("keeps the word lists' read beside the model's, with where they disagree", () => {
  recordIntent(
    {
      words: "kal   subah 6 baje ka alarm laga do " + "x".repeat(100),
      regexClass: "smart",
      cued: [],
      recent: [],
      modelClass: "normal",
      used: ["clock"],
    },
    1_000,
    s,
  );
  const [entry] = intentEntries(2_000, s);
  expect(entry.words).toHaveLength(80);
  expect(entry.words.startsWith("kal subah 6 baje")).toBe(true);
  expect(entry.diff).toEqual({
    model_class: "smart",
    class_differs: false,
    missed: ["clock"],
    unused: [],
  });
  expect(intentSummary(intentEntries(2_000, s))).toMatchObject({
    turns: 1,
    labelled: 1,
    class_differs: 0,
    missed_turns: 1,
    missed_by_group: { clock: 1 },
  });
});

it("forgets entries after two weeks, and on Clear", () => {
  recordIntent({ words: "hi", regexClass: "dumb", cued: [], recent: [], used: [] }, 0, s);
  recordIntent(
    { words: "news", regexClass: "smart", cued: ["system"], recent: [], used: [] },
    10 * DAY,
    s,
  );
  expect(intentEntries(10 * DAY, s)).toHaveLength(2);
  expect(intentEntries(15 * DAY, s).map((e) => e.words)).toEqual(["news"]);
  const [news] = intentEntries(15 * DAY, s);
  expect(news.diff).toMatchObject({ class_differs: null, unused: ["system"] });
  clearIntentLog(s);
  expect(intentEntries(15 * DAY, s)).toEqual([]);
});

it("never throws on a broken store", () => {
  mem.set(INTENT_LOG_KEY, "{not json");
  expect(intentEntries(0, s)).toEqual([]);
  const full = {
    ...s,
    setItem: () => {
      throw new Error("quota");
    },
  };
  expect(() =>
    recordIntent({ words: "hi", regexClass: "dumb", cued: [], recent: [], used: [] }, 0, full),
  ).not.toThrow();
});
