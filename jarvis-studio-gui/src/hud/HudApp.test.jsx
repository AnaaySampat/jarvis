import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
import { AskBar } from "./HudApp";

// The phone's one bottom button: it replaced the orb, the ask-bar mic and the tab-bar mic.
it("talks, sends what's typed, sends now while listening, and stops while busy", async () => {
  const fns = { onSend: vi.fn(), onListen: vi.fn(), onStop: vi.fn() };
  const bar = (props) => <AskBar merged status="idle" {...fns} {...props} />;
  let view;
  await act(async () => {
    view = create(bar());
  });
  const go = () =>
    view.root.find((n) => n.type === "button" && n.props.className?.startsWith("ask-go"));
  expect(go().props["aria-label"]).toBe("Talk");
  await act(async () => go().props.onClick());
  expect(fns.onListen).toHaveBeenCalledOnce();

  await act(async () => view.update(bar({ status: "listening" })));
  expect(go().props["aria-label"]).toBe("Send now");

  for (const status of ["thinking", "working", "speaking"]) {
    await act(async () => view.update(bar({ status, busy: true })));
    expect(go().props["aria-label"]).toBe("Stop");
  }
  await act(async () => go().props.onClick());
  expect(fns.onStop).toHaveBeenCalledOnce();

  // typed text wins: the button submits it, even while JARVIS is busy
  await act(async () => view.root.findByType("input").props.onChange({ target: { value: "hi" } }));
  expect(go().props["aria-label"]).toBe("Send");
  expect(go().props.type).toBe("submit");
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(fns.onSend).toHaveBeenCalledWith("hi");
  expect(go().props["aria-label"]).toBe("Stop");
  await act(async () => view.unmount());
});
