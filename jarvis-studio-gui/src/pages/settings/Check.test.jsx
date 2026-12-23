/* "Check my setup" as it's used: the first fix is the bar's, every other its own card, and the
   list looks again by itself when JARVIS is back in front. */
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { button, words } from "../readForTests";

const env = vi.hoisted(() => ({ on: false, slow: null }));
vi.mock("../../components/Sheet", () => import("../sheetForTests"));
vi.mock("../../components/AppControlGuide", () => ({
  default: ({ open }) => (open ? <p>The guide</p> : null),
}));
vi.mock("../../brain/platform", () => ({
  androidPlatform: { openAccessibilitySettings: async () => ({ ok: true, summary: "Opened." }) },
  homeNetwork: vi.fn(),
  requestNotificationAccess: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../../brain/setupCheck", () => ({
  checkSetup: vi.fn(async () => {
    const on = env.on;
    await env.slow;
    return {
      summary: "Checked.",
      fixes: on ? 1 : 2,
      items: [
        on
          ? { id: "a", status: "ok", title: "App control is on" }
          : {
              id: "a",
              status: "fix",
              title: "App control is off",
              fix: { action: "accessibility", label: "Turn on" },
            },
        {
          id: "b",
          status: "fix",
          title: "Notification access is off",
          detail: "I can't read them.",
          fix: { action: "notification_access", label: "Allow" },
        },
      ],
    };
  }),
}));

const { default: CheckPage } = await import("./Check");
const { requestNotificationAccess } = await import("../../brain/platform");

const page = new EventTarget();
beforeEach(() => {
  env.on = false;
  env.slow = null;
  page.visibilityState = "visible";
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

const see = (state) =>
  act(async () => {
    page.visibilityState = state;
    page.dispatchEvent(new Event("visibilitychange"));
  });
async function show() {
  let view;
  await act(async () => (view = create(<CheckPage open sysInfo={{}} go={vi.fn()} nav={{}} />)));
  return view;
}

it("looks when it opens, each time JARVIS is back in front, and when the network returns", async () => {
  const view = await show();
  expect(words(view)).toContain("App control is off");
  await see("hidden");
  env.on = true;
  await see("visible");
  expect(words(view)).toContain("App control is on");
  env.on = false;
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(words(view)).toContain("App control is off");
  // A look that began earlier and ends later doesn't put its old answer back.
  let end;
  env.slow = new Promise((done) => (end = done));
  await see("visible");
  env.slow = null;
  env.on = true;
  await see("visible");
  await act(async () => end());
  expect(words(view)).toContain("App control is on");
  await act(async () => view.unmount());
});

it("fixes what is pressed, not only the first thing", async () => {
  const view = await show();
  await act(async () => button(view, "Notification access is off").props.onClick());
  expect(requestNotificationAccess).toHaveBeenCalledOnce();
  await act(async () => button(view, "Turn on").props.onClick());
  expect(words(view)).toContain("The guide");
  await act(async () => view.unmount());
});
