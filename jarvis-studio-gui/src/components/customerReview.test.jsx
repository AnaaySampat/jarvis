import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import MobileQuickControls from "./MobileQuickControls";
import { WeatherWidget } from "../hud/widgets";
import GesturePanel from "../gestures/GesturePanel";
import ActivityView from "../gestures/ActivityView";
import { defaults } from "../gestures/engine";
import { documentId } from "../gestures/storage";
import { ChatOverlay } from "../hud/HudPanels";

vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("./Sheet", async (original) => ({
  ...(await original()),
  default: ({ open, children, footer }) =>
    open ? (
      <section>
        {children}
        {footer}
      </section>
    ) : null,
}));
vi.mock("./ResponseRenderer", () => ({ default: ({ text }) => <span>{text}</span> }));

const text = (node) => (typeof node === "string" ? node : node.children.map(text).join(""));
const button = (root, label) =>
  root.findAllByType("button").find((node) => (node.props["aria-label"] || text(node)) === label);
async function render(element) {
  let view;
  await act(async () => {
    view = create(element);
  });
  return view;
}
function controls(mode = "reading") {
  return {
    config: {
      ...defaults(),
      mode,
      reader: "Page one.\n\nPage two.",
      steps: "Boil water\nPour tea",
    },
    status: { running: false, starting: false, summary: "Camera is off.", idle: true },
    camera: {},
    supported: false,
    page: 0,
    step: 0,
    bookmarks: [],
    practice: false,
    paused: false,
    history: [],
    availability: {},
    timers: { timers: [], now: 0, busy: false, error: "", clearError: vi.fn() },
    changeConfig: vi.fn(),
    switchMode: vi.fn(),
    setPractice: vi.fn(),
    setPracticeTarget: vi.fn(),
    setPaused: vi.fn(),
    selectPage: vi.fn(),
    selectStep: vi.fn(),
    act: vi.fn(),
  };
}

it("leaves what JARVIS is doing, and Stop, to the bar at the bottom of the home", async () => {
  for (const [status, taskActive] of [
    ["listening", false],
    ["thinking", false],
    ["idle", true],
    ["speaking", false],
  ]) {
    const view = await render(<MobileQuickControls status={status} taskActive={taskActive} />);
    expect(view.root.findAllByProps({ role: "status" })).toHaveLength(0);
    expect(button(view.root, "Stop JARVIS")).toBeUndefined();
    await act(async () => view.unmount());
  }
});

it("has the ☰, the way to a new chat and the sound, and says when a reply came in unseen", async () => {
  const run = { onMenu: vi.fn(), onMute: vi.fn(), onNewChat: vi.fn() };
  const view = await render(<MobileQuickControls onMenu={run.onMenu} onMute={run.onMute} />);
  expect(button(view.root, "New chat")).toBeUndefined();
  await act(async () => view.update(<MobileQuickControls {...run} unread />));
  await act(async () => button(view.root, "Open menu, new reply").props.onClick());
  await act(async () => button(view.root, "Mute JARVIS").props.onClick());
  await act(async () => button(view.root, "New chat").props.onClick());
  for (const fn of Object.values(run)) expect(fn).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("keeps reading and the camera switch together, with preferences behind Settings", async () => {
  const value = controls();
  const view = await render(<GesturePanel controls={value} workspace />);
  expect(view.root.findAllByProps({ "aria-label": "Read" })).toHaveLength(1);
  expect(button(view.root, "Hands-free")).toBeDefined();
  expect(view.root.findAllByProps({ role: "tab" })).toHaveLength(0);
  await act(async () => button(view.root, "Gesture settings").props.onClick());
  expect(button(view.root, "Use Balanced response")).toBeDefined();
  expect(value.act).not.toHaveBeenCalled();
  await act(async () => button(view.root, "Back").props.onClick());
  expect(view.root.findAllByProps({ "aria-label": "Read" })).toHaveLength(1);
  await act(async () => view.unmount());
});

it("keeps Stop available in a live reading workspace", async () => {
  const value = { ...controls(), status: { running: true }, stop: vi.fn() };
  const view = await render(<GesturePanel controls={value} workspace />);
  await act(async () => button(view.root, "Stop").props.onClick());
  expect(value.stop).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("retains bookmark naming and return controls in the compact reader", async () => {
  const value = controls();
  value.bookmarks = [
    {
      at: 1,
      page: 1,
      name: "Riverside",
      excerpt: "Page two",
      documentId: documentId(value.config.reader),
    },
  ];
  value.renameBookmark = vi.fn();
  const view = await render(<ActivityView controls={value} />);
  await act(async () => button(view.root, "Bookmarks (1)").props.onClick());
  await act(async () => button(view.root, "Riverside").props.onClick());
  expect(value.selectPage).toHaveBeenCalledWith(1);
  expect(button(view.root, "Bookmarks (1)").props["aria-expanded"]).toBe(false);
  await act(async () => view.unmount());
});

it("keeps timer errors in Steps while preserving real timers in other activities", async () => {
  const value = controls("cooking");
  value.timers.error = "This only works on the device.";
  value.timers.timers = [
    { id: "tea", seconds: 10, label: "Tea", deadline: 10000, state: "running" },
  ];
  const view = await render(<ActivityView controls={value} />);
  expect(view.root.findAllByProps({ role: "alert" })).toHaveLength(1);
  await act(async () => button(view.root, "Dismiss timer message").props.onClick());
  expect(value.timers.clearError).toHaveBeenCalledOnce();
  await act(async () =>
    view.update(
      <ActivityView controls={{ ...value, config: { ...value.config, mode: "reading" } }} />,
    ),
  );
  expect(view.root.findAllByProps({ role: "alert" })).toHaveLength(0);
  expect(text(view.root)).toContain("Tea");
  expect(text(view.root)).not.toContain("This only works on the device.");
  await act(async () => view.unmount());
});

it("renders live tool activity inside the matching chat reply and retains it with the final answer", async () => {
  const call = { id: "call", tool: "set_timer", title: "Set a timer", input: "Duration: 300 seconds",
    state: "running", at: Date.now(), startedAt: Date.now() };
  const messages = [{ id: "user", role: "user", text: "Set a timer" },
    { id: "reply", role: "jarvis", text: "", finalized: false, toolActivity: [call] }];
  const view = await render(<ChatOverlay open status="thinking" messages={messages} />);
  expect(text(view.root)).toContain("set_timer");
  expect(text(view.root)).toContain("Running");
  await act(async () => view.update(<ChatOverlay open status="idle" messages={[messages[0],
    { ...messages[1], text: "Clock opened; check the timer.", finalized: true,
      toolActivity: [{ ...call, state: "unconfirmed", elapsedMs: 800 }] }]} />));
  expect(text(view.root)).toContain("Unconfirmed");
  expect(text(view.root)).toContain("Clock opened; check the timer.");
  expect(view.root.findAllByProps({ "aria-label": "Tools used" })).toHaveLength(1);
  await act(async () => view.unmount());
});

// The home's Recent chats opens the chat sheet on its saved chats (2026-12-14).
it("opens on the saved chats when the home asks for them", async () => {
  const props = {
    open: true,
    status: "idle",
    messages: [{ id: 1, role: "user", text: "Today's question" }],
    conversations: [{ id: "c1", title: "Yesterday's chat", ts: 0, count: 2 }],
    onOpenConversation: vi.fn(),
  };
  const view = await render(<ChatOverlay {...props} />);
  expect(text(view.root)).toContain("Today's question");
  await act(async () => view.update(<ChatOverlay {...props} historyAsk={{ n: 1 }} />));
  expect(text(view.root)).toContain("Yesterday's chat");
  await act(async () =>
    view.root
      .findAllByType("button")
      .find((b) => text(b).includes("Yesterday's chat"))
      .props.onClick(),
  );
  expect(props.onOpenConversation).toHaveBeenCalledWith("c1");
  expect(text(view.root)).toContain("Today's question"); // back on the chat
  // asked again from the home: the list again
  await act(async () => view.update(<ChatOverlay {...props} historyAsk={{ n: 2 }} />));
  expect(text(view.root)).toContain("Yesterday's chat");
  await act(async () => view.unmount());
});

it("offers provider setup inside a pending conversation and preserves its draft", async () => {
  const setup = vi.fn();
  const messages = [
    { id: 1, role: "user", text: "Plan a short walk" },
    { id: 2, role: "jarvis", text: "Set up an AI provider." },
  ];
  const props = {
    open: true,
    status: "idle",
    messages,
    onSetupProvider: setup,
    providerRequired: true,
  };
  const view = await render(<ChatOverlay {...props} />);
  const input = view.root.findByProps({ "aria-label": "Message JARVIS" });
  await act(async () => input.props.onChange({ target: { value: "Keep this draft" } }));
  await act(async () => button(view.root, "Set up an AI provider").props.onClick());
  expect(setup).toHaveBeenCalledOnce();
  await act(async () => view.update(<ChatOverlay {...props} open={false} />));
  expect(view.root.findAllByType("input")).toHaveLength(0);
  await act(async () => view.update(<ChatOverlay {...props} providerRequired={false} />));
  expect(view.root.findByProps({ "aria-label": "Message JARVIS" }).props.value).toBe(
    "Keep this draft",
  );
  expect(text(view.root)).toContain("Plan a short walk");
  expect(button(view.root, "Set up an AI provider")).toBeUndefined();
  await act(async () => view.unmount());
});

it("offers the correct Location recovery path directly from Weather", async () => {
  const open = vi.fn();
  const view = await render(<WeatherWidget open onOpenLocation={open} />);
  expect(text(view.root)).toContain("Settings → Advanced → Location");
  expect(text(view.root)).not.toContain("Files & Location");
  await act(async () => button(view.root, "Set location").props.onClick());
  expect(open).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});
