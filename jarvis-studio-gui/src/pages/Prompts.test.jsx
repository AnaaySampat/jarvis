import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("react-dom", () => ({ createPortal: (el) => el }));
vi.mock("../hooks/useAndroidBack", () => ({ useAndroidBack: vi.fn() }));
vi.mock("../utils/phone", () => ({ IS_MOBILE: true }));
import Prompts from "./Prompts";
import { mayI, whoIs } from "./asking";

vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
vi.stubGlobal("document", { body: {} });
let view;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = null;
});

const on = () => ({
  permission: vi.fn(),
  approval: vi.fn(),
  edit: vi.fn(async () => ({ ok: true })),
  editing: vi.fn(),
  choice: vi.fn(),
  passkey: vi.fn(() => true),
  clarify: vi.fn(),
});
const show = (props) =>
  act(async () => {
    const el = <Prompts {...props} />;
    if (view) view.update(el);
    else view = create(el);
  });
const words = (n) => (typeof n === "string" ? n : (n.children ?? []).map(words).join(""));
const sheet = () => view.root.findByProps({ role: "alertdialog" });
const button = (t) => sheet().findAll((n) => n.type === "button" && words(n) === t)[0];
const tap = (el) => act(async () => el.props.onClick());
const message = {
  risk: "R2",
  action: "message",
  target: "Papa (+1 555 0100) on WhatsApp",
  reason: "send it",
  text: "hello",
  editable: true,
};

it("shows who a message goes to and its exact words, and sends only on Send", async () => {
  const h = on();
  await show({ approval: message, on: h });
  expect(sheet().props["aria-label"]).toBe("Send to Papa on WhatsApp?");
  expect(words(sheet())).toContain("+1 555 0100");
  expect(
    words(sheet().findAll((n) => n.type === "p" && n.props.className.includes("pg-bubble"))[0]),
  ).toBe("hello");
  // A tap beside it isn't an answer.
  expect(view.root.findByProps({ className: "settings-overlay" }).props.onClick).toBeUndefined();
  await tap(button("Don’t send"));
  expect(h.approval).toHaveBeenLastCalledWith("deny");
  await tap(button("Send"));
  expect(h.approval).toHaveBeenLastCalledWith("allow");
});

it("has no Send while the words are being changed", async () => {
  const h = on();
  await show({ approval: message, on: h });
  await tap(button("Change the words"));
  expect(h.editing).toHaveBeenLastCalledWith(true);
  await show({ approval: message, editing: true, on: h });
  expect(button("Send")).toBeUndefined();
  expect(button("Save words")).toBeTruthy();
});

it("offers the whole task only for what can be undone, and never fills the button of the rest", async () => {
  const h = on();
  await show({ approval: { risk: "R2", action: "tap", reason: "press “Post”" }, on: h });
  await tap(button("Allow for this whole task"));
  expect(h.approval).toHaveBeenLastCalledWith("allow_task");
  await show({ approval: { risk: "R3", action: "tap", reason: "press “Delete”" }, on: h });
  expect(button("Allow for this whole task")).toBeUndefined();
  expect(button("Allow once").props.className).toContain("pg-main--careful");
  await tap(button("Don’t do it"));
  expect(h.approval).toHaveBeenLastCalledWith("deny");
});

it("passes on the PC's step, a pick and an answer", async () => {
  const h = on();
  await show({ permission: { id: 7, description: "type it" }, on: h });
  await tap(button("Allow"));
  expect(h.permission).toHaveBeenCalledWith(7, true);
  await show({ choice: { question: "Which Sam?", options: ["Sam Reed", "Sam Okafor"] }, on: h });
  await tap(button("Sam Okafor"));
  expect(h.choice).toHaveBeenLastCalledWith(1);
  await tap(button("Neither"));
  expect(h.choice).toHaveBeenLastCalledWith("cancel");
  await show({ clarify: { id: 3, taskId: "t", question: "Which folder?" }, on: h });
  await tap(button("Skip this"));
  expect(h.clarify).toHaveBeenCalledWith(3, "", "t");
});

it("asks short and keeps the rest word for word", () => {
  expect(mayI("send report.pdf to your PC.")).toEqual({
    ask: "May I send report.pdf to your PC?",
    what: "",
  });
  expect(mayI("run this on your phone: open Maps: then wait")).toEqual({
    ask: "May I run this on your phone?",
    what: "open Maps: then wait",
  });
  expect(mayI("x".repeat(90)).ask).toBe("May I do this?");
  expect(mayI(undefined).ask).toBe("May I do this?");
  expect(whoIs("Papa")).toEqual({ who: "Papa", number: "" });
});
