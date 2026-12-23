import { beforeEach, expect, it, vi } from "vitest";

const eventLogQuery = vi.hoisted(() => vi.fn());
vi.mock("../../brain/platform", async (real) => ({ ...(await real()), eventLogQuery }));
import { counted, markSeen, missedLine, missedRows, readMissed, seenSince } from "./missedLog";

const kept = new Map();
vi.stubGlobal("localStorage", {
  getItem: (k) => kept.get(k) ?? null,
  setItem: (k, v) => void kept.set(k, String(v)),
  removeItem: (k) => void kept.delete(k),
});
const NOW = new Date(2026, 11, 23, 17, 24).getTime();
const midnight = new Date(2026, 11, 23).getTime();
const note = (more) => ({
  source: "notification",
  kind: "message",
  pkg: "com.whatsapp",
  app: "WhatsApp",
  conversation: "Nina",
  sender: "Nina",
  text: "Running late",
  at: NOW - 6e4,
  ...more,
});
beforeEach(() => kept.clear());

it("starts at today's midnight, then at the last look", () => {
  expect(seenSince(NOW)).toBe(midnight);
  markSeen(NOW - 36e5);
  expect(seenSince(NOW)).toBe(NOW - 36e5);
});

it("doesn't count what JARVIS or the user sent as missed", () => {
  const items = [note(), note({ kind: "sent" }), { source: "jarvis", kind: "message", at: NOW }];
  expect(counted(items)).toBe("a message");
  expect(counted([])).toBe("");
});

it("tells an empty log from one that isn't kept, and from one it can't read", async () => {
  expect(missedLine({ on: true, items: [], since: midnight }, NOW)).toBe("Nothing since midnight");
  expect(missedLine({ on: false, items: [], since: midnight }, NOW)).toContain("not keeping");
  eventLogQuery.mockRejectedValue(new Error("no"));
  expect(await readMissed(NOW)).toBeNull();
  expect(missedLine(null, NOW)).toBe("");
});

it("puts a chat's messages on one line and hides codes", () => {
  const rows = missedRows([
    note(),
    note({ at: NOW - 12e4, text: "Hello" }),
    note({ app: "Bank", pkg: "bank", conversation: "Your bank", text: "Your code is 482913" }),
  ]);
  expect(rows).toHaveLength(2);
  expect(rows.find((r) => r.title === "Nina").sub).toContain("2 from WhatsApp");
  expect(rows.find((r) => r.title === "Your bank").sub).not.toContain("482913");
});
