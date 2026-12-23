import { expect, it } from "vitest";
import { chatThread, homeView, placeIn } from "./homeView";
import { dialReach } from "./homeOrb/ring";
import { isOld, REST_MS, threadMark } from "./useHomeRest";

const ask = { role: "user", text: "what's on tomorrow" };
const reply = { role: "jarvis", text: "Two things.", finalized: true };

it("pairs each request with its answer; a greeting alone is no conversation", () => {
  expect(chatThread([{ role: "jarvis", text: "Standing by." }])).toEqual([]);
  expect(chatThread([reply, ask, reply, ask])).toEqual([
    { q: ask, a: reply },
    { q: ask, a: null },
  ]);
});

it("shows one thing at a time, and never hides a conversation behind the orb", () => {
  const view = (o) => homeView({ status: "idle", thread: [], ...o });
  expect(view({}).name).toBe("hello");
  expect(view({ typing: true }).name).toBe("typing");
  expect(view({ status: "listening", typing: true }).name).toBe("listening");
  // a task started on the PC, with no request in this chat
  expect(view({ status: "working" }).name).toBe("working");

  const open = [{ q: ask, a: null }];
  const done = [{ q: ask, a: reply }];
  expect(view({ thread: open, status: "thinking" })).toEqual({ name: "chat", rise: true });
  // the words are here: the orb goes back to the bar while they are read out
  expect(view({ thread: done, status: "speaking" })).toEqual({ name: "chat", rise: false });
  expect(view({ thread: done, status: "listening" })).toEqual({ name: "chat", rise: true });
  expect(view({ thread: done, typing: true }).name).toBe("chat");
  expect(view({ thread: done, resting: true }).name).toBe("hello");
  expect(view({ thread: done, resting: true, typing: true }).name).toBe("typing");
});

it("gives the orb the middle of its box, as big as fits with its ring", () => {
  const box = { x: 20, y: 60, width: 320, height: 300 };
  const bare = placeIn(box, "hello", false);
  const ringed = placeIn(box, "hello", true);
  expect(bare).toMatchObject({ x: 180, y: 210, r: 108, listen: 0 });
  expect(ringed.r).toBeLessThan(bare.r);
  expect(dialReach(ringed.r)).toBeLessThanOrEqual(150);
  expect(placeIn(box, "listening", false).listen).toBe(1);
  // no room for an orb (keyboard up on a short phone): it isn't squeezed in
  expect(placeIn({ ...box, height: 60 }, "typing", false)).toBeNull();
});

it("knows a chat again after a restart, whatever the store cut off it", () => {
  const long = { q: { ...ask, id: "q9" }, a: { ...reply, id: "a9", text: "x".repeat(9000) } };
  const many = [...Array(30).fill({ q: ask, a: reply }), long];
  const kept = [{ ...long, a: { ...long.a, text: "x".repeat(4000) } }];
  expect(threadMark(kept)).toBe(threadMark(many));
  // another chat of the same length is another chat, and half an answer isn't one
  expect(threadMark([{ ...long, q: { ...long.q, id: "q8" } }])).not.toBe(threadMark(many));
  expect(threadMark([{ ...long, a: { ...long.a, streaming: true } }])).not.toBe(threadMark(many));
});

it("lets an old chat rest, but not a fresh one, nor one that got an answer meanwhile", () => {
  const thread = [{ q: ask, a: reply }];
  const mark = threadMark(thread);
  const now = 10 * REST_MS;
  expect(isOld(mark, { mark, at: now - REST_MS - 1 }, now)).toBe(true);
  expect(isOld(mark, { mark, at: now - 60_000 }, now)).toBe(false);
  // the answer came while JARVIS was closed
  const before = threadMark([{ q: ask, a: null }]);
  expect(isOld(mark, { mark: before, at: 0 }, now)).toBe(false);
  expect(isOld(mark, null, now)).toBe(false); // first start after the update
  expect(isOld("", { mark: "", at: 0 }, now)).toBe(false);
});
