import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import AlarmClashSetting from "./AlarmClashSetting";

vi.mock("../brain/platform", () => ({ alarmClashConfig: vi.fn() }));

const text = (node) => node.children.map((c) => (typeof c === "string" ? c : text(c))).join("");

async function render(read) {
  let view;
  await act(async () => {
    view = create(<AlarmClashSetting read={read} />);
  });
  return view;
}
const toggle = (view) => view.root.find((n) => n.type === "input" && n.props.role === "switch");

it("shows the phone's switch and what the phone answers", async () => {
  const read = vi.fn().mockResolvedValueOnce({ enabled: true });
  const view = await render(read);
  expect(read).toHaveBeenCalledWith("get");
  expect(toggle(view).props.checked).toBe(true);
  read.mockResolvedValueOnce({ enabled: false });
  await act(async () => toggle(view).props.onChange({ target: { checked: false } }));
  expect(read).toHaveBeenLastCalledWith("off");
  expect(toggle(view).props.checked).toBe(false);
  // No answer leaves it where the phone last said.
  read.mockResolvedValueOnce(null);
  await act(async () => toggle(view).props.onChange({ target: { checked: true } }));
  expect(toggle(view).props.checked).toBe(false);
});

it("says so when the phone can't be read", async () => {
  const view = await render(vi.fn().mockResolvedValue(null));
  expect(view.root.findAll((n) => n.props.role === "switch")).toHaveLength(0);
  expect(text(view.root.findByProps({ role: "status" }))).toMatch(/Couldn.t read/);
});
