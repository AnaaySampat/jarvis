import { useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { REST_MS, readSeen, threadMark, useHomeRest } from "./useHomeRest";

const ask = { id: "q1", role: "user", text: "what's on tomorrow" };
const reply = { id: "a1", role: "jarvis", text: "Two things.", finalized: true };
const asked = [{ q: ask, a: null }];
const answered = [{ q: ask, a: reply }];

let state;
function Probe(props) {
  const value = useHomeRest(props.thread, props.status ?? "idle", props.enabled);
  useEffect(() => {
    state = value;
  });
  return null;
}
function phone() {
  const kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => kept.set(k, v),
  });
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", doc);
  return (visibilityState) =>
    act(async () => {
      doc.visibilityState = visibilityState;
      doc.dispatchEvent(new Event("visibilitychange"));
    });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows an answer that came while JARVIS was away, however long ago", async () => {
  vi.useFakeTimers({ now: 1_000_000_000 });
  const go = phone();
  let view;
  await act(async () => {
    view = create(<Probe thread={asked} status="thinking" />);
  });
  await go("hidden");
  await act(async () => view.update(<Probe thread={answered} />));
  expect(readSeen().mark).toBe(threadMark(asked)); // not seen yet
  vi.advanceTimersByTime(REST_MS + 60_000);
  await go("visible");
  expect(state[0]).toBe(false);

  // Read now. The next time it is old.
  await go("hidden");
  vi.advanceTimersByTime(REST_MS + 60_000);
  await go("visible");
  expect(state[0]).toBe(true);
  await act(async () => state[1]());
  expect(state[0]).toBe(false);
  await act(async () => view.unmount());
});

it("keeps nothing on the desktop", async () => {
  phone();
  let view;
  await act(async () => {
    view = create(<Probe thread={answered} enabled={false} />);
  });
  expect(readSeen()).toBeNull();
  expect(state[0]).toBe(false);
  await act(async () => view.unmount());
});
