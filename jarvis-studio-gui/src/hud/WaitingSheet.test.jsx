import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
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
  shown: "s1",
};
const which = {
  id: "q1",
  kind: "question",
  title: "Which Priya?",
  body: "Priya Shah or Priya Mehta\nThree people match.",
  expiresAt: Date.now() + 30 * MIN,
  payload: { options: ["Priya Shah", "Priya Mehta"] },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function render(rows, router, { onClose = vi.fn(), only } = {}) {
  const list = vi.fn().mockResolvedValue(rows);
  function Probe() {
    return (
      <WaitingSheet open onClose={onClose} waiting={useWaiting({ list, router })} only={only} />
    );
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
  expect(router.answer).toHaveBeenCalledWith("q1", "pick:1", "list", undefined);
});

it("sends through the phone's router, settles, and says what the phone said", async () => {
  const router = { answer: vi.fn(async () => ({ ok: false, summary: "Already answered." })) };
  const { view, list, onClose } = await render([send], router);
  list.mockResolvedValue([]);
  collected.mockClear();
  await act(async () => button(view, "Send").props.onClick());
  expect(router.answer).toHaveBeenCalledWith("d1", "send", "list", "s1");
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

const later = () => {
  let settle;
  const promise = new Promise((resolve) => (settle = resolve));
  return { promise, settle };
};
const buttons = (view) => view.root.findAllByType("button").map(text).filter(Boolean);

it("shows the one it was opened for, and never another in its place", async () => {
  const router = { answer: vi.fn(async () => ({ ok: true, summary: "Sent to Priya Shah." })) };
  const { view, list } = await render([which, send], router, { only: "d1" });
  expect(view.root.findAllByType("h3").map(text)).toEqual([send.title]);
  list.mockResolvedValue([which]);
  await act(async () => button(view, "Send").props.onClick());
  expect(view.root.findAllByType("h3")).toHaveLength(0);
  expect(text(view.root)).toBe("Sent to Priya Shah.Close");

  const gone = await render([which], router, { only: "d1" });
  expect(text(gone.view.root)).toBe("This one isn't waiting any more.Close");
});

it("asks again when the words were changed under it", async () => {
  const edited = {
    ...send,
    body: "running late",
    payload: { action: "message", text: "running late" },
    shown: "s2",
  };
  const router = {
    answer: vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: "changed",
        summary: "It was changed. Read it again, then tap Send.",
        decision: edited,
      })
      .mockResolvedValue({ ok: true, summary: "Sent." }),
  };
  const { view, list } = await render([send], router);
  list.mockResolvedValue([edited]);
  await act(async () => button(view, "Send").props.onClick());
  expect(text(view.root.findByType("blockquote"))).toBe("running late");
  expect(text(view.root.findByProps({ role: "status" }))).toContain("Read it again");
  await act(async () => button(view, "Send").props.onClick());
  expect(router.answer.mock.calls.map((c) => c[3])).toEqual(["s1", "s2"]);
});

it("doesn't take a failed read for an empty list", async () => {
  vi.useFakeTimers();
  const { view, list } = await render([send]);
  list.mockResolvedValue(null);
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(button(view, "Send").props.disabled).toBe(false);
  list.mockRejectedValue(new Error("busy"));
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(button(view, "Send")).toBeTruthy();
  // Its own time still counts.
  await act(async () => vi.advanceTimersByTimeAsync(90 * MIN));
  expect(text(view.root)).toContain("Nothing is waiting.");
});

it("an older read that answers late doesn't bring back what a newer one dropped", async () => {
  vi.useFakeTimers();
  const { view, list } = await render([send, which]);
  const slow = later();
  list.mockReturnValueOnce(slow.promise).mockResolvedValue([which]);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  await act(async () => slow.settle([send, which]));
  expect(view.root.findAllByType("h3").map(text)).toEqual([which.title]);
});

it("holds an answered row until the phone was read again, and only that row", async () => {
  const router = { answer: vi.fn(async () => ({ ok: true, summary: "Sent." })) };
  const other = { ...send, id: "d2", title: "Send to Papa?", kind: "call" };
  const { view, list } = await render([send, other], router);
  const slow = later();
  list.mockReturnValueOnce(slow.promise);
  await act(async () => void button(view, "Send").props.onClick());
  expect(router.answer).toHaveBeenCalledOnce();
  expect(button(view, "Send").props.disabled).toBe(true);
  expect(button(view, "Call").props.disabled).toBe(false);
  await act(async () => slow.settle(null)); // it couldn't be read
  expect(button(view, "Send").props.disabled).toBe(true);
  list.mockResolvedValue([send, other]);
  await act(async () => void button(view, "Call").props.onClick());
  expect(button(view, "Send").props.disabled).toBe(false);
});

it("stops looking while JARVIS is hidden, and looks at once when it's back", async () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", doc);
  const show = (visibilityState) =>
    act(async () => {
      doc.visibilityState = visibilityState;
      doc.dispatchEvent(new Event("visibilitychange"));
    });
  const { list } = await render([]);
  await show("hidden");
  await act(async () => vi.advanceTimersByTimeAsync(10 * MIN));
  expect(list).toHaveBeenCalledTimes(1);
  await show("visible");
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(list).toHaveBeenCalledTimes(3);
});

it("drops a row answered on its notification as soon as JARVIS has the focus back", async () => {
  const win = new EventTarget();
  vi.stubGlobal("addEventListener", win.addEventListener.bind(win));
  vi.stubGlobal("removeEventListener", win.removeEventListener.bind(win));
  const { view, list } = await render([send]);
  expect(text(view.root)).toContain("Priya");
  list.mockResolvedValue([]);
  await act(async () => void win.dispatchEvent(new Event("focus")));
  expect(text(view.root)).not.toContain("Priya");
});

it("doesn't say an answer from before it was closed over the next decision", async () => {
  const sent = later();
  const router = { answer: vi.fn(() => sent.promise) };
  const { view, list } = await render([send, which], router);
  await act(async () => void button(view, "Send").props.onClick());
  await act(async () => view.root.findByProps({ "aria-label": "Close" }).props.onClick());
  collected.mockClear();
  list.mockResolvedValue([which]);
  await act(async () => sent.settle({ ok: true, summary: "Sent to Priya Shah." }));
  expect(text(view.root)).not.toContain("Sent to Priya Shah.");
  // Its outcome is still taken in: the chat row settles from it.
  expect(collected).toHaveBeenCalledOnce();
  expect(view.root.findAllByType("h3").map(text)).toEqual([which.title]);
});

it("says what a file send needs, and quotes only words that go", async () => {
  const body = "File: Jet.html (12 KB). You tap Send in WhatsApp.";
  const payload = { action: "message", text: "", file: "/x/Jet.html", fileName: "Jet.html" };
  const { view } = await render([{ ...send, body, payload }]);
  expect(view.root.findAllByType("blockquote")).toHaveLength(0);
  expect(text(view.root)).toContain(body);
  expect(text(view.root)).not.toContain("With the file");
});

it("says what a pick does by what the question is for", async () => {
  const ask = (payload, body = "") => [
    { ...which, body, payload: { ...which.payload, ...payload } },
  ];
  const words = async (rows) => text((await render(rows)).view.root);
  expect(await words(ask({ then: { action: "message" } }))).toContain(
    "Picking a person sends nothing. The message to them gets its own Send.",
  );
  expect(await words(ask({ then: { action: "call" } }))).toContain("The call gets its own Call.");
  expect(await words(ask({}))).toContain("Picking a person sends nothing by itself.");
  const task = await render(ask({ task: true }, "A phone task is waiting for your answer."));
  expect(text(task.view.root)).toContain("A phone task is waiting for your answer.");
  expect(text(task.view.root)).not.toMatch(/person|gets its own|nothing goes/);
  expect(buttons(task.view)).toEqual(["Priya Shah", "Priya Mehta", "Cancel"]);
});
