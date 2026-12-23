import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { NO_ROOM_WARNING, useConversations } from "./useConversations";
import { ChatOverlay } from "../../hud/HudPanels";
import { PersistentStore } from "../../brain/memory/store";

vi.mock("../../components/Sheet", async (original) => ({
  ...(await original()),
  default: ({ open, actions, children }) =>
    open ? (
      <section>
        {actions}
        {children}
      </section>
    ) : null,
}));

let view;
afterEach(async () => {
  await act(async () => view?.unmount());
});

/** The hook over a real store holding "old chat" in Recents and "current chat" open.
 *  Writes to a key containing `full.key` fail, as localStorage does when it's full. */
async function setup() {
  const entries = new Map();
  const full = { key: "" };
  const store = new PersistentStore({
    get: (key) => entries.get(key) ?? null,
    set: (key, value) => {
      if (full.key && key.includes(full.key)) throw new Error("QuotaExceededError");
      entries.set(key, value);
    },
    remove: (key) => void entries.delete(key),
  });
  await store.appendTurn({ role: "user", content: "old chat" });
  await store.archiveConversation();
  await store.appendTurn({ role: "user", content: "current chat" });
  const props = {
    memoryRef: { current: store },
    setMessages: vi.fn(),
    restoreChat: (turns) => turns.map((t) => t.content),
    removeChatActivity: vi.fn(),
    hasKey: false,
    speak: vi.fn(),
    pushWarning: vi.fn(),
  };
  let api;
  function Harness() {
    api = useConversations(props);
    return null;
  }
  await act(async () => {
    view = create(<Harness />);
  });
  props.setMessages.mockClear(); // the launch hydration
  const titles = () => api.conversations.map((c) => c.title);
  return {
    props,
    full,
    titles,
    list: () => api.conversations,
    oldId: api.conversations[0].id,
    run: (fn) => act(() => fn(api)),
  };
}

it("opens a saved chat and lists the one it replaced", async () => {
  const h = await setup();
  await h.run((api) => api.openConversation(h.oldId));
  expect(h.props.setMessages).toHaveBeenCalledWith(["old chat"]);
  expect(h.titles()).toEqual(["current chat"]);
  expect(h.props.pushWarning).not.toHaveBeenCalled();
});

it("leaves the chat on screen and says why when there's no room to save it", async () => {
  const h = await setup();
  h.full.key = "recents";
  await h.run((api) => api.newConversation());
  await h.run((api) => api.openConversation(h.oldId));
  expect(h.props.setMessages).not.toHaveBeenCalled();
  expect(h.props.pushWarning.mock.calls).toEqual([[NO_ROOM_WARNING], [NO_ROOM_WARNING]]);
  expect(h.titles()).toEqual(["old chat"]);
});

it("ignores a tap on a chat that's already gone, without a storage warning", async () => {
  const h = await setup();
  await h.run((api) => api.openConversation("t_gone"));
  expect(h.props.setMessages).not.toHaveBeenCalled();
  expect(h.props.pushWarning).not.toHaveBeenCalled();
});

it("lists each saved chat with its age and message count, in the desktop's shape", async () => {
  const h = await setup();
  const [saved] = h.list();
  // As the PC's list_conversations sends them: epoch seconds and a count.
  expect(Math.abs(saved.ts - Date.now() / 1000)).toBeLessThan(60);
  expect(saved.count).toBe(1);
  expect(saved.last).toBe(""); // nothing was answered in it

  const row = async (c) => {
    await act(async () => {
      view.update(<ChatOverlay key={c.count} open onClose={() => {}} conversations={[c]} />);
    });
    await act(async () => view.root.findByProps({ label: "Recent chats" }).props.onClick());
    return view.root.findByProps({ className: "sp-desc" }).children.join("");
  };
  expect(await row(saved)).toBe("just now, 1 message");
  expect(await row({ ...saved, ts: saved.ts - 3600, count: 4 })).toBe("1 h ago, 4 messages");
});
