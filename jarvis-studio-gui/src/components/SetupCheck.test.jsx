/* "Check my setup" as it's used: fixes are named by their finding, and the list looks again
 * by itself when JARVIS is back in front. */
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ on: false, slow: null }));
vi.mock("../brain/platform", () => ({
  androidPlatform: {
    openAccessibilitySettings: async () => ({
      ok: true,
      summary: "Opened Accessibility settings.",
    }),
  },
  homeNetwork: vi.fn(),
  requestNotificationAccess: vi.fn(),
}));
const allow = (action) => ({ action, label: "Allow" });
vi.mock("../brain/setupCheck", () => ({
  checkSetup: vi.fn(async () => {
    const on = env.on;
    await env.slow;
    return {
      summary: "Checked.",
      fixes: 1,
      items: [
        on
          ? { id: "a", status: "ok", title: "App control is on" }
          : { id: "a", status: "fix", title: "App control is off", fix: allow("accessibility") },
        { id: "b", status: "fix", title: "Calendar is off", fix: allow("calendar") },
      ],
    };
  }),
}));

const { default: SetupCheck } = await import("./SetupCheck");

const page = new EventTarget();
beforeEach(() => {
  env.on = false;
  env.slow = null;
  page.visibilityState = "visible";
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

const titles = (view) =>
  view.root.findAllByProps({ className: "sp-label" }).map((s) =>
    s.props.children
      .filter((c) => typeof c === "string")
      .join("")
      .trim(),
  );
const see = (state) =>
  act(async () => {
    page.visibilityState = state;
    page.dispatchEvent(new Event("visibilitychange"));
  });

it("looks again each time JARVIS is back in front, and when the network returns", async () => {
  let view;
  await act(async () => (view = create(<SetupCheck onNavigate={vi.fn()} />)));
  await act(async () => view.root.findByType("button").props.onClick());
  const fix = view.root.findByProps({ "aria-label": "Allow: App control is off" });
  // Android's settings open after the answer: JARVIS is still in front when it comes.
  await act(async () => fix.props.onClick());
  await see("hidden");
  env.on = true;
  await see("visible");
  expect(titles(view)).toEqual(["App control is on", "Calendar is off"]);
  env.on = false;
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(titles(view)[0]).toBe("App control is off");
  // A look that began earlier and ends later doesn't put its old answer back.
  let end;
  env.slow = new Promise((done) => (end = done));
  await see("visible");
  env.slow = null;
  env.on = true;
  await see("visible");
  await act(async () => end());
  expect(titles(view)[0]).toBe("App control is on");
  await act(async () => view.unmount());
});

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
