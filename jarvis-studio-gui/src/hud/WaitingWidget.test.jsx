import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("../brain/platform", async (importOriginal) => ({
  ...(await importOriginal()),
  androidPlatform: {},
  decisionList: vi.fn(async () => []),
}));
const collected = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../brain/decisions", () => ({ collectDecisions: collected }));
import WaitingWidget from "./WaitingWidget";

const text = (node) => node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");
const button = (view, label) => view.root.find((n) => n.type === "button" && text(n) === label);

const send = {
  id: "d1",
  kind: "message",
  title: "Send to Priya Shah on WhatsApp?",
  body: "on my way",
  state: "open",
  expiresAt: Date.now() + 90 * 60_000,
  payload: { action: "message", text: "on my way" },
};
const which = {
  id: "q1",
  kind: "question",
  title: "Which Priya?",
  body: "Three people match.",
  state: "open",
  expiresAt: Date.now() + 30 * 60_000,
  payload: { options: ["Priya Shah", "Priya Mehta", "Priya Rao"] },
};

async function render(list, router) {
  let view;
  await act(async () => {
    view = create(<WaitingWidget list={list} router={router} />);
  });
  return view;
}

it("shows nothing when nothing waits", async () => {
  const view = await render(
    vi.fn(async () => []),
    { answer: vi.fn() },
  );
  expect(view.toJSON()).toBeNull();
});

it("answers a parked send and says what the phone said", async () => {
  const list = vi.fn().mockResolvedValueOnce([send]).mockResolvedValue([]);
  const router = { answer: vi.fn(async () => ({ ok: true, summary: "Sent to Priya Shah." })) };
  const view = await render(list, router);
  expect(text(view.root)).toContain("Send to Priya Shah on WhatsApp?");
  await act(async () => button(view, "Send").props.onClick());
  expect(router.answer).toHaveBeenCalledWith("d1", "send", "list");
  // Native hands this answer over like one from the notification: the chat row, the
  // contact and the approval ledger settle from it at once.
  expect(collected).toHaveBeenCalledTimes(1);
  expect(text(view.root)).toContain("Sent to Priya Shah.");
});

it("offers every person and a Cancel for a question, even with three", async () => {
  const list = vi.fn().mockResolvedValue([which]);
  const router = { answer: vi.fn(async () => ({ ok: true, summary: "Cancelled." })) };
  const view = await render(list, router);
  for (const name of which.payload.options) expect(button(view, name)).toBeTruthy();
  await act(async () => button(view, "Priya Rao").props.onClick());
  expect(router.answer).toHaveBeenLastCalledWith("q1", "pick:2", "list");
  await act(async () => button(view, "Cancel").props.onClick());
  expect(router.answer).toHaveBeenLastCalledWith("q1", "cancel", "list");
});
