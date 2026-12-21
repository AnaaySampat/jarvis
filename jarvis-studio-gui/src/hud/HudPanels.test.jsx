import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { MemoryOverlay } from "./HudPanels";

vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("./TeachByShowing", () => ({ RecordDemonstration: () => null }));
const traceStatus = vi.hoisted(() => vi.fn(async () => ({ available: false })));
vi.mock("../brain/memory/operatorTraces", () => ({ traceStatus }));

vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });

it("reads newly kept tasks on reopening Playbooks and keeps closed Memory out of focus", async () => {
  const panel = (open) => <MemoryOverlay open={open} memory={{}} />;
  let view;
  await act(async () => {
    view = create(panel(true));
  });
  const tab = view.root.find((n) => n.type === "span" && n.children[0] === "Playbooks");
  await act(async () => tab.parent.props.onClick());
  expect(traceStatus).toHaveBeenCalledOnce();
  await act(async () => view.update(panel(false)));
  expect(view.root.findByProps({ className: "memx " }).props.inert).toBe("");
  await act(async () => view.update(panel(true)));
  expect(traceStatus).toHaveBeenCalledTimes(2);
  await act(async () => view.unmount());
});
