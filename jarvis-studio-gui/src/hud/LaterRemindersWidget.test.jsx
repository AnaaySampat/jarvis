import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("../brain/platform", async (importOriginal) => ({
  ...(await importOriginal()),
  reminderList: vi.fn(async () => []),
}));
import LaterRemindersWidget from "./LaterRemindersWidget";

const text = (node) => node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");
const at = new Date(2026, 11, 25, 9, 0).getTime();
const row = { id: `${at}|call the coaching office`, text: "call the coaching office", at };

async function render(list, runAction) {
  let view;
  await act(async () => {
    view = create(<LaterRemindersWidget list={list} runAction={runAction} />);
  });
  return view;
}

it("lists a later reminder and cancels it on the second tap", async () => {
  const list = vi.fn().mockResolvedValueOnce([row]).mockResolvedValue([]);
  const runAction = vi.fn(async () => ({ ok: true, summary: "Cancelled the reminder." }));
  const view = await render(list, runAction);
  expect(text(view.root)).toContain("call the coaching office");
  const cancel = () => view.root.find((n) => n.type === "button" && /cancel/i.test(text(n)));
  await act(async () => cancel().props.onClick());
  expect(runAction).not.toHaveBeenCalled();
  await act(async () => cancel().props.onClick());
  expect(runAction).toHaveBeenCalledWith({ type: "reminder", do: "cancel", id: row.id });
  expect(text(view.root)).toContain("Cancelled the reminder.");
});

it("says so when the phone can't be read", async () => {
  const view = await render(
    vi.fn(async () => null),
    vi.fn(),
  );
  expect(text(view.root)).toContain("Couldn't read the phone's reminders.");
});
