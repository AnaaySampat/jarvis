/* The audio route behind hands-free with earbuds: read only while the switch is on and
 * JARVIS is on screen, and decided by the core (voice.rs) from what AudioRoute.kt says. */
import { act, create } from "react-test-renderer";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ snapshot: null, polls: 0 }));
vi.mock("../../brain/platform", () => ({
  pollAudioRoute: vi.fn(async () => {
    native.polls += 1;
    return native.snapshot;
  }),
}));

import { ROUTE_POLL_MS, useHandsFree } from "./useHandsFree";
import { handsFreeNow } from "../../brain/handsFree";

const BUDS = {
  seq: 1,
  output: { type: "bluetooth_a2dp", name: "Galaxy Buds2" },
  input: { type: "builtin_mic", name: "" },
  carMode: false,
};

let hook;
let view;
function Harness({ stored }) {
  const current = useHandsFree({ stored });
  useEffect(() => {
    hook = current;
  });
  return null;
}
async function render(stored) {
  await act(async () => {
    if (view) view.update(<Harness stored={stored} />);
    else view = create(<Harness stored={stored} />);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  native.snapshot = BUDS;
  native.polls = 0;
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reads nothing while the switch is off, and changes nothing", async () => {
  await render({ conversationMode: true });
  await act(async () => vi.advanceTimersByTime(ROUTE_POLL_MS * 3));
  expect(native.polls).toBe(0);
  expect(hook.handsFree).toMatchObject({ active: false, bargeIn: false, followUp: true });
  expect(hook.handsFree.followUpMs).toBe(5000);
  expect(handsFreeNow()).toBeNull(); // no route indicator
});

it("follows the route while it's on, and lets go when switched off", async () => {
  await render({ handsFree: true });
  expect(hook.handsFree).toMatchObject({ bargeIn: true, followUp: true, followUpMs: 8000 });
  expect(hook.handsFree.route.label).toBe("Galaxy Buds2");
  expect(hook.handsFreeRef.current).toBe(hook.handsFree);
  expect(handsFreeNow()).toBe(hook.handsFree);

  // The earbuds come out: the next read sees the speaker.
  native.snapshot = { ...BUDS, seq: 2, output: { type: "builtin_speaker", name: "" } };
  await act(async () => vi.advanceTimersByTime(ROUTE_POLL_MS));
  expect(hook.handsFree).toMatchObject({ bargeIn: false, followUp: false });
  expect(hook.handsFree.route.label).toBe("Phone speaker");

  // A failed read keeps the last route.
  native.snapshot = null;
  await act(async () => vi.advanceTimersByTime(ROUTE_POLL_MS));
  expect(hook.handsFree.route.label).toBe("Phone speaker");

  await render({ handsFree: false });
  const polls = native.polls;
  await act(async () => vi.advanceTimersByTime(ROUTE_POLL_MS * 3));
  expect(native.polls).toBe(polls);
  expect(hook.handsFree.bargeIn).toBe(false);
  expect(handsFreeNow()).toBeNull();
});

it("doesn't read the route while JARVIS is off screen", async () => {
  document.visibilityState = "hidden";
  await render({ handsFree: true });
  await act(async () => vi.advanceTimersByTime(ROUTE_POLL_MS * 3));
  expect(native.polls).toBe(0);
  expect(hook.handsFree.route.kind).toBe("unknown");
  document.visibilityState = "visible";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(native.polls).toBe(1);
  expect(hook.handsFree.route.kind).toBe("earbuds");
});

it("drives in the car: short spoken replies, no cutting in over the car's speakers", async () => {
  native.snapshot = { ...BUDS, output: { type: "bluetooth_a2dp", name: "MY VW 1234" } };
  await render({ handsFree: true });
  expect(hook.handsFree).toMatchObject({ driving: true, bargeIn: false, active: true });
  expect(hook.handsFree.route.label).toBe("Car: MY VW 1234");
});
