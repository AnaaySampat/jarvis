/* Several findings can share a fix's words, so each button says which finding it's for. */
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("../brain/platform", () => ({
  androidPlatform: {},
  homeNetwork: vi.fn(),
  requestNotificationAccess: vi.fn(),
}));
vi.mock("../brain/setupCheck", () => ({
  checkSetup: async () => ({
    summary: "2 things need you.",
    fixes: 2,
    items: [
      { id: "a", status: "fix", title: "App control is off", fix: { action: "x", label: "Allow" } },
      { id: "b", status: "fix", title: "Calendar is off", fix: { action: "y", label: "Allow" } },
    ],
  }),
}));

const { default: SetupCheck } = await import("./SetupCheck");

it("names each fix by what it fixes, since several say Allow", async () => {
  let view;
  await act(async () => (view = create(<SetupCheck onNavigate={vi.fn()} />)));
  await act(async () => view.root.findByType("button").props.onClick());
  const fixes = view.root.findAllByType("button").filter((b) => b.props.children === "Allow");
  expect(fixes.map((b) => b.props["aria-label"])).toEqual([
    "Allow: App control is off",
    "Allow: Calendar is off",
  ]);
  await act(async () => view.unmount());
});
