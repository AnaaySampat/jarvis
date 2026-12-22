import { expect, it } from "vitest";
import {
  finishChatToolReply,
  settleParkedRows,
  updateChatToolActivity,
  type ToolChatMessage,
} from "./chatToolActivity";
import {
  finishToolActivity,
  toolActivity,
  type ToolActivityEvent,
} from "../brain/toolActivity";
const event = (id: string, state: ToolActivityEvent["state"], at = 10): ToolActivityEvent => ({
  ...toolActivity("get_time", {}, id),
  state,
  at,
});
it("keeps parallel calls independent and attaches the final answer to the same reply", () => {
  let messages: ToolChatMessage[] = [{ id: "u", role: "user", text: "Check time and date" }];
  messages = updateChatToolActivity(messages, "reply", event("a", "running"), true);
  messages = updateChatToolActivity(messages, "reply", event("b", "running"));
  messages = updateChatToolActivity(messages, "reply", event("b", "completed", 20));
  expect(messages[1].toolActivity?.map((r) => r.state)).toEqual(["running", "completed"]);
  messages = updateChatToolActivity(messages, "reply", event("a", "completed", 21));
  messages = finishChatToolReply(messages, {
    id: "reply",
    role: "jarvis",
    text: "Here are both results",
    actions: [{ image: "artifact" }],
  });
  expect(messages).toHaveLength(2);
  expect(messages[1]).toMatchObject({
    finalized: true,
    streaming: false,
    text: "Here are both results",
    actions: [{ image: "artifact" }],
  });
  expect(messages[1].toolActivity).toHaveLength(2);
});
it("never regresses a finished row or attaches late updates to the next reply", () => {
  let messages = updateChatToolActivity([], "old", event("a", "completed"), true);
  messages = updateChatToolActivity(messages, "old", event("a", "running", 11));
  expect(messages[0].toolActivity?.[0].state).toBe("completed");
  messages = updateChatToolActivity(messages, "new", event("b", "running", 12), true);
  messages = updateChatToolActivity(messages, "old", event("a", "unconfirmed", 13));
  expect(messages[1].toolActivity?.[0].id).toBe("b");
  expect(updateChatToolActivity([], "old", event("a", "completed", 20))).toEqual([]);
});
it("does not fabricate success for calls left pending when the turn ends", () => {
  let messages = updateChatToolActivity([], "reply", event("a", "queued"), true);
  messages = updateChatToolActivity(messages, "reply", event("b", "running"));
  messages = finishChatToolReply(messages, { id: "reply", role: "jarvis", text: "Stopped" });
  expect(messages[0].toolActivity?.map((r) => r.state)).toEqual(["not_run", "unconfirmed"]);
  messages = updateChatToolActivity(messages, "reply", event("b", "completed", Date.now() + 1));
  expect(messages[0].toolActivity?.[1].state).toBe("completed");
});

// Device run 2026-12-17: a send parked on its notification and sent from there later
// still read "Not run" in the chat.
it("settles a parked send's row by what its decision did", () => {
  const events: ToolActivityEvent[] = [];
  const context = toolActivity("send_message", {}, "s1");
  finishToolActivity(
    (e) => events.push(e),
    context,
    { ok: false, summary: "Waiting.", error: "approval_parked", data: { decisionId: "d-1" } },
    0,
  );
  expect(events[0]).toMatchObject({ state: "not_run", decisionId: "d-1" });
  let messages: ToolChatMessage[] = updateChatToolActivity([], "reply", events[0], true);
  expect(messages[0].toolActivity?.[0].decisionId).toBe("d-1");

  // Still open, or another decision: nothing changes.
  let settled = settleParkedRows(messages, [{ id: "d-2", state: "done", ok: true }]);
  expect(settled.changed).toEqual([]);
  settled = settleParkedRows(messages, [{ id: "d-1", state: "done", ok: true }], Date.now() + 5);
  expect(settled.messages[0].toolActivity?.[0].state).toBe("completed");
  expect(settled.changed.map((m) => m.id)).toEqual(["reply"]);
  messages = settled.messages;
  for (const [state, ok, shown] of [
    ["failed", false, "failed"],
    ["unverified", false, "unconfirmed"],
    ["declined", false, "not_run"],
    ["expired", false, "not_run"],
  ] as const) {
    const again = settleParkedRows(
      updateChatToolActivity([], "r2", { ...events[0], id: "s2" }, true),
      [{ id: "d-1", state, ok }],
      Date.now() + 5,
    );
    expect(again.messages[0].toolActivity?.[0].state).toBe(shown);
  }
});

it("shows the manual send for both immediate and parked file approvals", () => {
  const events: ToolActivityEvent[] = [];
  const ctx = toolActivity("send_message", {}, "s1");
  finishToolActivity((e) => events.push(e), ctx, {
    ok: true, summary: "Attached.", data: { sent: false, attached: "private.html" },
  }, 0);
  const live = updateChatToolActivity([], "reply", events[0], true);
  const parked = updateChatToolActivity([], "reply", {
    ...ctx, at: 1, state: "not_run", decisionId: "d1",
  }, true);
  const late = settleParkedRows(parked, [
    { id: "d1", state: "done", ok: true, payload: { file: "/private.html" } },
  ]);
  for (const rows of [late.messages, live]) {
    expect(rows[0].toolActivity?.[0]).toMatchObject({
      state: "unconfirmed", attached: true, summary: "Attached. Tap Send in WhatsApp.",
    });
    expect(JSON.stringify(rows)).not.toContain("private.html");
  }
});
