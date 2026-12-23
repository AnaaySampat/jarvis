import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
vi.mock("../brain/platform", async (importOriginal) => ({
  ...(await importOriginal()),
  androidPlatform: {},
  decisionList: vi.fn(async () => []),
}));
const collected = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../brain/decisions", () => ({ collectDecisions: collected }));
vi.mock("../components/Sheet", () => ({
  default: ({ open, onClose, children }) =>
    open ? (
      <section>
        <button type="button" aria-label="Close" onClick={onClose} />
        {children}
      </section>
    ) : null,
}));
import WaitingSheet from "./WaitingSheet";
import { useWaiting } from "./useWaiting";

const MIN = 60_000;
const text = (node) => node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");
const button = (view, label) => view.root.find((n) => n.type === "button" && text(n) === label);
const send = {
  id: "d1",
  kind: "message",
  title: "Send to Priya Shah on WhatsApp?",
  body: "on my way",
  expiresAt: Date.now() + 90 * MIN,
  payload: { action: "message", text: "on my way,\n10 min", fileName: "map.pdf" },
};
const which = {
  id: "q1",
  kind: "question",
  title: "Which Priya?",
  body: "Priya Shah or Priya Mehta\nThree people match.",
  expiresAt: Date.now() + 30 * MIN,
  payload: { options: ["Priya Shah", "Priya Mehta"] },
};

async function render(rows, router, onClose = vi.fn()) {
  const list = vi.fn().mockResolvedValue(rows);
  function Probe() {
    return <WaitingSheet open onClose={onClose} waiting={useWaiting({ list, router })} />;
  }
  let view;
  await act(async () => {
    view = create(<Probe />);
  });
  return { view, list, onClose };
}

it("shows who it's for and exactly the words the row will send", async () => {
  const { view } = await render([send]);
  expect(text(view.root)).toContain("Send to Priya Shah on WhatsApp?");
  // The payload's words, not the shorter body: they are what goes.
  expect(text(view.root.findByType("blockquote"))).toBe("on my way,\n10 min");
  expect(text(view.root)).toContain("With the file map.pdf");
  expect(text(view.root)).toContain("1 h 30 min left");
});

it("fills the button that sends, never Cancel", async () => {
  const { view } = await render([send, which]);
  expect(button(view, "Send").props.className).toBe("ws-go");
  const cancels = view.root.findAll((n) => n.type === "button" && text(n) === "Cancel");
  expect(cancels.map((c) => c.props.className)).toEqual(["ws-cancel", "ws-cancel"]);
});

it("puts the soonest to run out first, and offers a question's people", async () => {
  const router = { answer: vi.fn(async () => ({ ok: true, summary: "Picked." })) };
  const { view } = await render([send, which], router);
  expect(view.root.findAllByType("h3").map(text)).toEqual([which.title, send.title]);
  expect(text(view.root)).not.toContain("Priya Shah or Priya Mehta");
  await act(async () => button(view, "Priya Mehta").props.onClick());
  expect(router.answer).toHaveBeenCalledWith("q1", "pick:1", "list");
});

it("sends through the phone's router, settles, and says what the phone said", async () => {
  const router = { answer: vi.fn(async () => ({ ok: false, summary: "Already answered." })) };
  const { view, list, onClose } = await render([send], router);
  list.mockResolvedValue([]);
  collected.mockClear();
  await act(async () => button(view, "Send").props.onClick());
  expect(router.answer).toHaveBeenCalledWith("d1", "send", "list");
  expect(collected).toHaveBeenCalledOnce();
  expect(text(view.root)).toContain("Already answered.");
  expect(text(view.root)).toContain("Nothing else is waiting.");
  await act(async () => button(view, "Close").props.onClick());
  expect(onClose).toHaveBeenCalledOnce();
  expect(text(view.root)).not.toContain("Already answered.");
});

it("takes one answer at a time, and never claims a send that broke", async () => {
  let fail;
  const router = { answer: vi.fn(() => new Promise((_, no) => (fail = no))) };
  const { view } = await render([send], router);
  await act(async () => void button(view, "Send").props.onClick());
  expect(button(view, "Send").props.disabled).toBe(true);
  expect(button(view, "Cancel").props.disabled).toBe(true);
  await act(async () => fail(new Error("gone")));
  expect(text(view.root)).toContain("That didn't go through.");
  expect(button(view, "Send").props.disabled).toBe(false);
});

it("a call is a Call, and an unknown kind can only be cancelled", async () => {
  const call = { ...send, kind: "call", title: "Call Mum?", body: "", payload: { action: "call" } };
  const { view } = await render([call, { ...send, id: "x", kind: "later" }]);
  expect(button(view, "Call")).toBeTruthy();
  expect(view.root.findAll((n) => n.type === "button" && text(n) === "Send")).toHaveLength(0);
});
