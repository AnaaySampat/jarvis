import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../components/Sheet", () => import("./sheetForTests"));
vi.mock("../components/ResponseRenderer", () => ({ default: ({ text }) => <p>{text}</p> }));
const store = vi.hoisted(() => ({ list: [], one: null }));
const made = vi.hoisted(() => ({
  listArtifacts: vi.fn(async () => store.list),
  getArtifact: vi.fn(async () => store.one),
  deleteArtifact: vi.fn(async () => {}),
  saveDraft: vi.fn(async () => ({ ok: true })),
}));
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("removeEventListener", () => {});
vi.mock("../brain/artifacts", async (real) => ({ ...(await real()), ...made }));
import { PageBarContext } from "../components/pageBar";
import Chats from "./Chats";
import Conversation from "./Conversation";
import { button, field, words } from "./readForTests";

const saved = (id, title, last = "An answer.") => ({
  id,
  title,
  preview: title,
  last,
  count: 2,
  ts: Math.floor(Date.now() / 1000) - 60,
});
const chat = (over = {}) => ({
  status: "idle",
  messages: [],
  conversations: [],
  runAction: vi.fn(),
  onNotify: vi.fn(),
  onSend: vi.fn(async () => true),
  onWarm: vi.fn(),
  onStop: vi.fn(),
  onUpload: vi.fn(),
  onListen: vi.fn(),
  onNewChat: vi.fn(),
  onOpenConversation: vi.fn(),
  onDeleteConversation: vi.fn(),
  onRefreshConversations: vi.fn(),
  onClearConversations: vi.fn(),
  onConversationMode: vi.fn(),
  onToggleAgents: vi.fn(),
  activeAgent: "auto",
  ...over,
});
const nav = () => ({
  home: vi.fn(),
  chats: vi.fn(),
  conversation: vi.fn(),
  artifacts: vi.fn(),
  settings: vi.fn(),
  today: vi.fn(),
});
const show = async (Page, c, n = nav(), say = vi.fn()) => {
  let view;
  await act(async () => {
    view = create(
      <PageBarContext.Provider value={{ ask: vi.fn(), listen: vi.fn(), say }}>
        <Page open onClose={vi.fn()} nav={n} chat={c} />
      </PageBarContext.Provider>,
      { createNodeMock: (el) => (el.type === "textarea" ? { style: {}, scrollHeight: 48 } : null) },
    );
  });
  return view;
};
const press = (view, name) => act(async () => button(view, name).props.onClick());
const type = (view, label, value) =>
  act(async () => field(view, label).props.onChange({ target: { value } }));
beforeEach(() => {
  store.list = [];
  store.one = null;
  vi.clearAllMocks();
});

it("opens a saved chat over the page", async () => {
  const c = chat({ conversations: [saved("c1", "Trains to Bath")] });
  const n = nav();
  await press(await show(Chats, c, n), "Trains to Bath");
  expect(c.onOpenConversation).toHaveBeenCalledWith("c1");
  expect(n.conversation).toHaveBeenCalled();
});

it("finds a chat by how it began or ended", async () => {
  const conversations = ["a", "b", "c", "d", "e"].map((x) => saved(x, `Chat ${x}`));
  conversations.push(saved("f", "Boat", "Second Wind it is."));
  const view = await show(Chats, chat({ conversations }));
  await type(view, "Find a chat", "second wind");
  expect(words(view)).toContain("Boat");
  expect(words(view)).not.toContain("Chat a");
});

it("deletes the one that was picked, or all, only after asking", async () => {
  const c = chat({ conversations: [saved("c1", "Trains"), saved("c2", "Boats")] });
  const view = await show(Chats, c);
  await press(view, "More");
  await press(view, "Delete one");
  await press(view, "Boats");
  expect(c.onOpenConversation).not.toHaveBeenCalled();
  expect(c.onDeleteConversation).not.toHaveBeenCalled();
  await press(view, "Delete it");
  expect(c.onDeleteConversation).toHaveBeenCalledWith("c2");

  const again = await show(Chats, c);
  await press(again, "More");
  await press(again, "Delete all saved chats");
  expect(c.onClearConversations).not.toHaveBeenCalled();
  await press(again, "Delete 2 chats");
  expect(c.onClearConversations).toHaveBeenCalled();
});

it("shows a page it made without letting it run", async () => {
  const page = {
    id: "p",
    kind: "page",
    title: "Tips",
    content: "<script>x()</script>",
    updated: 1,
  };
  store.list = [page];
  const view = await show(Chats, chat());
  const frame = view.root.findByType("iframe");
  expect(frame.props.sandbox).toBe("");
  expect(frame.props.srcDoc).toContain("default-src 'none'");
});

it("asks for a change in the home's bar, and deletes only after asking", async () => {
  const doc = { id: "d", kind: "doc", title: "Packing list", content: "# Hi", updated: 1 };
  store.list = [doc];
  store.one = doc;
  const say = vi.fn();
  const view = await show(Chats, chat(), nav(), say);
  await press(view, "Packing list");
  await press(view, "Change something");
  expect(say).toHaveBeenCalledWith("In “Packing list”, ");
  await press(view, "More");
  await press(view, "Delete it");
  expect(made.deleteArtifact).not.toHaveBeenCalled();
  await press(view, "Delete it");
  expect(made.deleteArtifact).toHaveBeenCalledWith("d");
});

it("keeps what was typed when it couldn't be saved", async () => {
  const doc = { id: "d", kind: "doc", title: "Packing list", content: "one", updated: 1 };
  store.list = [doc];
  store.one = doc;
  made.saveDraft.mockResolvedValueOnce({ ok: false, summary: "There’s no room." });
  const view = await show(Chats, chat());
  await press(view, "Packing list");
  await press(view, "More");
  await press(view, "Edit it yourself");
  await type(view, "Edit Packing list", "one two");
  await press(view, "Save");
  expect(words(view)).toContain("There’s no room.");
  expect(field(view, "Edit Packing list").props.value).toBe("one two");
});

const send = (view) =>
  act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));

it("sends what is typed, and gives it back when it wasn't sent", async () => {
  const c = chat({ onSend: vi.fn(async () => false) });
  const view = await show(Conversation, c);
  await type(view, "Message JARVIS", " Hello ");
  await send(view);
  expect(c.onSend).toHaveBeenCalledWith("Hello");
  expect(field(view, "Message JARVIS").props.value).toBe("Hello");
});

it("sends nothing while it works, and stops it instead", async () => {
  const c = chat({ status: "thinking", messages: [{ id: 1, role: "user", text: "Hi" }] });
  const view = await show(Conversation, c);
  await type(view, "Message JARVIS", "More");
  await send(view);
  expect(c.onSend).not.toHaveBeenCalled();
  expect(words(view)).toContain("Thinking…");
  await press(view, "Stop");
  expect(c.onStop).toHaveBeenCalled();
});

it("sends a typed message while an answer is only being read out", async () => {
  const c = chat({ status: "speaking" });
  const view = await show(Conversation, c);
  expect(button(view, "Stop")).toBeTruthy();
  await type(view, "Message JARVIS", "Next");
  await send(view);
  expect(c.onSend).toHaveBeenCalledWith("Next");
});

it("leads to the keys when an answer needs one, and keeps the ways to answer in More", async () => {
  const n = nav();
  const c = chat({
    providerRequired: true,
    messages: [
      { id: 1, role: "user", text: "Hi" },
      { id: 2, role: "jarvis", text: "I need a key." },
    ],
  });
  const view = await show(Conversation, c, n);
  await press(view, "Set up an AI provider");
  expect(n.settings).toHaveBeenCalledWith("keys");
  await press(view, "More");
  await press(view, "Conversation mode");
  expect(c.onConversationMode).toHaveBeenCalledWith(true);
});
