import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("../components/ResponseRenderer", () => ({ default: ({ text }) => <span>{text}</span> }));
import PhoneHome, { Composer } from "./PhoneHome";
import { weatherLine } from "./homeData";

const text = (view) => JSON.stringify(view.toJSON());
function FakeOrb({ onClick, label }) {
  return <button type="button" className="orb" onClick={onClick} aria-label={label} />;
}

it("says the weather as a sentence that reads right for every kind of condition", () => {
  const w = (condition) => weatherLine({ temp: 24.6, condition, location: "Mumbai, Maharashtra" });
  expect(w("overcast")).toBe("It's 25° and overcast in Mumbai.");
  expect(w("light rain")).toBe("It's 25° in Mumbai, with light rain.");
  expect(w("thunderstorm")).toBe("It's 25° in Mumbai, with thunderstorms.");
  expect(weatherLine({ temp: 3, condition: "—", location: "—" })).toBe("It's 3°.");
  expect(weatherLine({ temp: null })).toBe("");
  expect(weatherLine(undefined)).toBe("");
});

// The bar's one button replaced the orb, the ask-bar mic and the tab-bar mic.
it("talks with the orb, sends what's typed, and stops while busy", async () => {
  const fns = { onSend: vi.fn(), onListen: vi.fn(), onStop: vi.fn() };
  const bar = (props) => <Composer Core={FakeOrb} status="idle" {...fns} {...props} />;
  let view;
  await act(async () => {
    view = create(bar());
  });
  const go = () =>
    view.root.find((n) => n.type === "button" && /orb|ph-go/.test(n.props.className || ""));
  expect(go().props["aria-label"]).toBe("Talk");
  await act(async () => go().props.onClick());
  expect(fns.onListen).toHaveBeenCalledOnce();

  await act(async () => view.update(bar({ status: "listening" })));
  expect(go().props["aria-label"]).toBe("Send now");
  expect(view.root.findByType("input").props.placeholder).toBe("Listening…");

  // a phone task running while the chat is idle shows Stop too
  for (const props of [{ status: "thinking" }, { status: "speaking" }, { status: "idle" }]) {
    await act(async () => view.update(bar({ ...props, busy: true })));
    expect(go().props["aria-label"]).toBe("Stop");
  }
  await act(async () => go().props.onClick());
  expect(fns.onStop).toHaveBeenCalledOnce();

  await act(async () => view.root.findByType("input").props.onChange({ target: { value: "hi" } }));
  expect(go().props["aria-label"]).toBe("Send");
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(fns.onSend).toHaveBeenCalledWith("hi");
  await act(async () => view.unmount());
});

it("opens on the greeting, then shows only what was asked here and its answer", async () => {
  const restored = [
    { role: "user", text: "yesterday's question" },
    { role: "jarvis", text: "Yesterday's answer." },
    { role: "user", text: "and another" },
    { role: "jarvis", text: "Another old answer." },
  ];
  const home = (props) => (
    <PhoneHome status="idle" messages={[]} onAsk={vi.fn()} runAction={vi.fn()} {...props} />
  );
  let view;
  await act(async () => {
    view = create(home());
  });
  // the saved chat arrives after the screen opens: still the greeting
  await act(async () => view.update(home({ messages: restored })));
  expect(text(view)).toContain("Good");
  expect(text(view)).not.toContain("old answer");

  // an instant command answers without the status ever leaving idle
  const asked = [...restored, { role: "user", text: "what time is it" }];
  await act(async () => view.update(home({ status: "thinking", messages: asked })));
  expect(text(view)).toContain("what time is it");
  expect(text(view)).toContain("Thinking…");
  const answered = [...asked, { role: "jarvis", text: "It's 8:20 AM." }];
  await act(async () => view.update(home({ messages: answered })));
  expect(text(view)).toContain("It's 8:20 AM.");

  const clear = view.root.findAll((n) => n.type === "button" && n.children.includes("Clear"))[0];
  await act(async () => clear.props.onClick());
  expect(text(view)).not.toContain("It's 8:20 AM.");
  expect(text(view)).toContain("Good");

  // a new chat replaces the list: back to the greeting, then the next request shows
  const fresh = [{ role: "jarvis", text: "Standing by." }];
  await act(async () => view.update(home({ messages: fresh })));
  expect(text(view)).toContain("Good");
  await act(async () =>
    view.update(
      home({
        messages: [...fresh, { role: "user", text: "hello" }, { role: "jarvis", text: "Hi." }],
      }),
    ),
  );
  expect(text(view)).toContain("Hi.");
  await act(async () => view.unmount());
});
