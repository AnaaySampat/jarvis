import { act, create } from "react-test-renderer";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// WhatsAppQueue.kt: each command is given to JS once, one at a time.
const native = vi.hoisted(() => ({ waiting: [], polls: [], replies: [] }));
vi.mock("../../brain/tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../../brain/platform", () => ({
  whatsappConfig: vi.fn(async () => ({ ok: true, access: true })),
  pollWhatsapp: vi.fn(async (since) => {
    native.polls.push(since);
    const next = native.waiting.find((c) => c.seq > since);
    if (next) native.waiting = native.waiting.filter((c) => c !== next);
    return { boot: 1, seq: 9, access: true, commands: next ? [next] : [] };
  }),
  whatsappReply: vi.fn(async (seq, text) => {
    native.replies.push({ seq, text });
    return { ok: true, summary: "sent" };
  }),
}));

import { useWhatsApp } from "./useWhatsApp";

let hook;
let view;
const asked = [];
const brain = {
  askFromWhatsApp: vi.fn(async (text) => {
    asked.push(text);
    return { reply: `Done: ${text}.`, ok: true };
  }),
};
const brainRef = { current: brain };
const busyRef = { current: false };
const phoneTaskStopRef = { current: false };
const beginChat = vi.fn(async () => ({ request: {}, finish: vi.fn(async () => {}) }));
const setStatus = () => {};
const pushWarning = () => {};

const ALWAYS = { waMode: "always", waAllowed: "Asha" };
const said = (seq, text, ago = 0) => ({ seq, sender: "Asha", text, at: Date.now() - ago });

function Harness(props) {
  const current = useWhatsApp({
    stored: ALWAYS,
    secretsReady: true,
    pcState: "idle",
    busyRef,
    brainRef,
    phoneTaskStopRef,
    setStatus,
    beginChat,
    pushWarning,
    ...props,
  });
  useEffect(() => {
    hook = current;
  }, [current]);
  return null;
}
const show = (props) =>
  act(async () => {
    if (view) view.update(<Harness {...props} />);
    else view = create(<Harness {...props} />);
  });
const after = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  native.waiting = [];
  native.polls = [];
  native.replies = [];
  asked.length = 0;
  brainRef.current = brain;
  busyRef.current = false;
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.useRealTimers();
});

it("runs what is waiting and answers each command", async () => {
  native.waiting = [said(1, "torch on"), said(2, "torch off")];
  await show();
  await after(3_100);
  expect(asked).toEqual(["torch on", "torch off"]);
  expect(native.replies).toEqual([
    { seq: 1, text: "Done: torch on." },
    { seq: 2, text: "Done: torch off." },
  ]);
  expect(hook.waAccess).toBe(true);
});

it("leaves a command alone until the keys are read and the brain is there", async () => {
  native.waiting = [said(1, "weather")];
  await show({ secretsReady: false });
  await after(10_000);
  // Not even polled: a command is given out once, and would be spent on a missing-key error.
  expect(native.polls).toEqual([]);
  brainRef.current = null;
  await show({ secretsReady: true });
  await after(3_100);
  expect(native.polls).toEqual([]);
  brainRef.current = brain;
  await after(1_500);
  expect(asked).toEqual(["weather"]);
});

it("doesn't take a command while another turn is running", async () => {
  native.waiting = [said(1, "weather")];
  busyRef.current = true;
  await show();
  await after(20_000);
  // Still the phone's to bring back if JARVIS is closed now; it knows JS is awake.
  expect(native.waiting).toHaveLength(1);
  expect(native.polls.length).toBeGreaterThan(10);
  busyRef.current = false;
  await after(1_500);
  expect(asked).toEqual(["weather"]);
  expect(native.replies).toEqual([{ seq: 1, text: "Done: weather." }]);
});

it("tells the sender when that turn doesn't end", async () => {
  native.waiting = [said(1, "weather")];
  busyRef.current = true;
  await show();
  await after(62_000);
  expect(asked).toEqual([]);
  expect(native.replies).toHaveLength(1);
  expect(native.replies[0].text).toMatch(/busy/);
});
