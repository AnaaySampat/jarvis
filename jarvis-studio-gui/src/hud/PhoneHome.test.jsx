import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("../components/ResponseRenderer", () => ({ default: ({ text }) => <span>{text}</span> }));
vi.mock("../components/Sheet", () => ({
  default: ({ open, children }) => (open ? <section>{children}</section> : null),
}));
import PhoneHome, { Composer } from "./PhoneHome";
import { weatherLine } from "./homeData";
import { wmo } from "../brain/wmoCodes";

const text = (view) => JSON.stringify(view.toJSON());
function FakeOrb({ onClick, label }) {
  return <button type="button" className="orb" onClick={onClick} aria-label={label} />;
}

it("says the weather as a sentence that reads right for every kind of condition", () => {
  const w = (code) =>
    weatherLine({ temp: 24.6, condition: wmo(code)[0], code, location: "Mumbai, Maharashtra" });
  expect(w(3)).toBe("It's 25° and overcast in Mumbai.");
  expect(w(61)).toBe("It's 25° in Mumbai, with light rain.");
  expect(w(95)).toBe("It's 25° in Mumbai, with thunderstorms.");
  // The code decides the sentence, not the words: a description with no code reads "with".
  expect(weatherLine({ temp: 24.6, condition: "overcast", location: "—" })).toBe(
    "It's 25°, with overcast.",
  );
  expect(weatherLine({ temp: 3, condition: "—", location: "—" })).toBe("It's 3°.");
  expect(weatherLine({ temp: null })).toBe("");
  expect(weatherLine(undefined)).toBe("");
});

// Focusing the box means a request is coming: the brain opens the model's connection then.
it("asks the brain to warm up when the ask box is focused", async () => {
  const onWarm = vi.fn();
  let view;
  await act(async () => {
    view = create(
      <Composer Core={FakeOrb} status="idle" onSend={vi.fn()} onListen={vi.fn()} onWarm={onWarm} />,
    );
  });
  await act(async () => view.root.findByProps({ "aria-label": "Ask JARVIS" }).props.onFocus());
  expect(onWarm).toHaveBeenCalledOnce();
});

// The bar's one button replaced the orb, the ask-bar mic and the tab-bar mic.
it("talks with the orb, sends what's typed, and stops while busy", async () => {
  const fns = { onSend: vi.fn(), onListen: vi.fn(), onStop: vi.fn() };
  const bar = (props) => <Composer Core={FakeOrb} status="idle" {...fns} {...props} />;
  let view;
  await act(async () => {
    view = create(bar());
  });
  const go = () =>
    view.root.find((n) => n.type === "button" && /orb|ph-go/.test(n.props.className || ""));
  expect(go().props["aria-label"]).toBe("Talk");
  await act(async () => go().props.onClick());
  expect(fns.onListen).toHaveBeenCalledOnce();

  await act(async () => view.update(bar({ status: "listening" })));
  expect(go().props["aria-label"]).toBe("Send now");
  expect(view.root.findByType("input").props.placeholder).toBe("Listening…");

  // a phone task running while the chat is idle shows Stop too
  for (const props of [{ status: "thinking" }, { status: "speaking" }, { status: "idle" }]) {
    await act(async () => view.update(bar({ ...props, busy: true })));
    expect(go().props["aria-label"]).toBe("Stop");
  }
  await act(async () => go().props.onClick());
  expect(fns.onStop).toHaveBeenCalledOnce();

  await act(async () => view.root.findByType("input").props.onChange({ target: { value: "hi" } }));
  expect(go().props["aria-label"]).toBe("Send");
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(fns.onSend).toHaveBeenCalledWith("hi");
  await act(async () => view.unmount());
});

// A request JARVIS can't take yet (still working on the last) isn't sent, and a warning
// says so; it used to vanish from the bar as well (2026-12-11).
it("gives the words back when the request wasn't sent, and only then", async () => {
  const onSend = vi.fn(async () => false);
  let view;
  await act(async () => {
    view = create(<Composer Core={FakeOrb} status="thinking" busy onSend={onSend} />);
  });
  const input = () => view.root.findByType("input");
  const submit = () => view.root.findByType("form").props.onSubmit({ preventDefault() {} });
  await act(async () => input().props.onChange({ target: { value: "  and the weather " } }));
  await act(async () => submit());
  expect(onSend).toHaveBeenCalledWith("and the weather");
  expect(input().props.value).toBe("and the weather");

  // Sent (the reading it cut short stopped): the bar stays clear.
  onSend.mockResolvedValueOnce(true);
  await act(async () => submit());
  expect(input().props.value).toBe("");
  await act(async () => view.unmount());
});

// The home shows the same chat as the Conversation screen, saved requests included: it
// used to keep only what was asked since it opened, so older ones were missing (2026-12-14).
it("shows the whole chat, saved requests included, and the greeting for a new one", async () => {
  const fns = { onOpenChat: vi.fn(), onNewChat: vi.fn(), onOpenHistory: vi.fn() };
  const home = (props) => (
    <PhoneHome
      status="idle"
      messages={[]}
      onAsk={vi.fn()}
      runAction={vi.fn()}
      {...fns}
      {...props}
    />
  );
  const restored = [
    { role: "user", text: "yesterday's question", finalized: true },
    { role: "jarvis", text: "Yesterday's answer.", finalized: true },
  ];
  let view;
  await act(async () => {
    view = create(home({ hasHistory: true }));
  });
  // nothing asked yet: the greeting, and the saved chats one tap away
  expect(text(view)).toContain("Good");
  const button = (label) =>
    view.root.findAll((n) => n.type === "button" && n.children.includes(label))[0];
  await act(async () => button("Recent chats").props.onClick());
  expect(fns.onOpenHistory).toHaveBeenCalledOnce();

  // the chat restored at launch shows, as it does in the chat screen
  await act(async () => view.update(home({ messages: restored })));
  expect(text(view)).toContain("Yesterday's answer.");
  expect(text(view)).not.toContain("Good");

  // a new request goes under it, with its answer
  const asked = [...restored, { role: "user", text: "what time is it" }];
  await act(async () => view.update(home({ status: "thinking", messages: asked })));
  expect(text(view)).toContain("Yesterday's answer.");
  expect(text(view)).toContain("what time is it");
  expect(text(view)).toContain("Thinking…");
  const answered = [...asked, { role: "jarvis", text: "It's 8:20 AM." }];
  await act(async () => view.update(home({ messages: answered })));
  expect(text(view)).toContain("It's 8:20 AM.");
  expect(text(view)).toContain("yesterday's question");

  // New chat saves this one to Recent chats (the brain does that) and starts empty
  await act(async () => button("New chat").props.onClick());
  expect(fns.onNewChat).toHaveBeenCalledOnce();
  await act(async () => button("Recent chats").props.onClick());
  expect(fns.onOpenHistory).toHaveBeenCalledTimes(2);
  await act(async () => button("Open chat").props.onClick());
  expect(fns.onOpenChat).toHaveBeenCalledOnce();

  // the new, empty chat (or one with only the greeting): back to the greeting
  for (const messages of [[], [{ role: "jarvis", text: "Standing by." }]]) {
    await act(async () => view.update(home({ messages })));
    expect(text(view)).toContain("Good");
    expect(text(view)).not.toContain("It's 8:20 AM.");
  }
  await act(async () => view.unmount());
});

it("the + holds a photo, a web search for the next request, and the routines on their own page", async () => {
  const more = {
    routines: [{ name: "movie night" }],
    runRoutine: vi.fn(),
    onPhoto: vi.fn(),
    searchNext: false,
    onSearchNext: vi.fn(),
    onOpenIdeas: vi.fn(),
  };
  const bar = (m = more) => (
    <Composer Core={FakeOrb} status="idle" onSend={vi.fn()} onListen={vi.fn()} more={m} />
  );
  let view;
  await act(async () => {
    view = create(bar());
  });
  const words = (n) => (typeof n === "string" ? n : n.children.map(words).join(""));
  const label = (n) => n.props["aria-label"] || words(n);
  const button = (re) => view.root.findAll((n) => n.type === "button" && re.test(label(n)))[0];
  const open = () => act(async () => button(/^More/).props.onClick());

  await open();
  await act(async () => button(/Search the web/).props.onClick());
  expect(more.onSearchNext).toHaveBeenCalledWith(true);
  expect(view.root.findAll((n) => n.type === "section")).toHaveLength(0); // the menu closed

  await open();
  expect(button(/Short replies/)).toBeUndefined();
  expect(button(/Movie night/)).toBeUndefined(); // routines are a page of their own
  await act(async () => button(/^Routines/).props.onClick());
  await act(async () => button(/Movie night/).props.onClick());
  expect(more.runRoutine).toHaveBeenCalledWith("movie night");
  await open();
  expect(button(/Movie night/)).toBeUndefined(); // reopening starts on the menu again
  await act(async () => button(/^Routines/).props.onClick());
  await act(async () => button(/Edit routines/).props.onClick());
  expect(more.onOpenIdeas).toHaveBeenCalledOnce();

  // while it's on, a chip in the bar says so and turns it off
  await act(async () => view.update(bar({ ...more, searchNext: true })));
  expect(view.root.findByProps({ "aria-label": "Ask JARVIS" }).props.placeholder).toBe(
    "Search the web for…",
  );
  await act(async () => button(/Turn it off/).props.onClick());
  expect(more.onSearchNext).toHaveBeenLastCalledWith(false);
  await act(async () => view.unmount());
});

// Only a table, or only code, has no words to say aloud, and the home showed nothing at all.
it("shows an answer that is only a visual", async () => {
  const home = (props) => (
    <PhoneHome status="idle" messages={[]} onAsk={vi.fn()} runAction={vi.fn()} {...props} />
  );
  const ask = { role: "user", text: "make a table of fruit" };
  const table = '[TABLE]{"columns":["Fruit"],"rows":[["Apples"]]}[/TABLE]';
  let view;
  for (const only of [table, "```js\nconst a = 1;\n```"]) {
    const answer = { role: "jarvis", text: only, finalized: true };
    await act(async () => {
      view = create(home({ messages: [ask, answer] }));
    });
    // ResponseRenderer (stubbed here) gets the whole reply and draws it.
    const drawn = view.root.findAll((n) => n.type === "span" && n.props.children === only);
    expect(drawn).toHaveLength(1);
    expect(text(view)).not.toContain("Thinking…");
    await act(async () => view.unmount());
  }
});

// The tools a reply runs used to show only in the chat: home said "Thinking…" while
// make_artifact ran and send_message failed (2026-12-14).
it("shows the tools a reply uses on the home, running and then failed", async () => {
  const onStopTask = vi.fn();
  const home = (props) => (
    <PhoneHome
      status="working"
      messages={[]}
      onAsk={vi.fn()}
      runAction={vi.fn()}
      onStopTask={onStopTask}
      {...props}
    />
  );
  const ask = { role: "user", text: "make a calculator and send it to Papa" };
  const row = (state, extra = {}) => ({
    id: "t1",
    tool: "make_artifact",
    title: "Make a page, document or code",
    state,
    input: "Inputs kept private",
    at: 1,
    startedAt: 1,
    ...extra,
  });
  let view;
  await act(async () => {
    view = create(home());
  });
  const running = { role: "jarvis", text: "", streaming: true, toolActivity: [row("running")] };
  await act(async () => view.update(home({ messages: [ask, running] })));
  expect(text(view)).toContain("Tools used");
  expect(text(view)).toContain("make_artifact");
  expect(text(view)).toContain("Running");
  expect(text(view)).toContain("Working on it…"); // still waiting for the words
  // The brain says "thinking" while a tool runs: the row above is running, so it's working
  // (device run 2026-12-17).
  await act(async () => view.update(home({ status: "thinking", messages: [ask, running] })));
  expect(text(view)).toContain("Working on it…");
  expect(text(view)).not.toContain("Thinking…");

  const failed = {
    role: "jarvis",
    text: "I couldn't send it.",
    finalized: true,
    toolActivity: [
      row("completed", { elapsedMs: 10 }),
      {
        ...row("failed", { elapsedMs: 3 }),
        id: "t2",
        tool: "send_message",
        title: "Send a message",
      },
    ],
  };
  await act(async () => view.update(home({ status: "idle", messages: [ask, failed] })));
  expect(text(view)).toContain("send_message");
  expect(text(view)).toContain("Failed");
  expect(text(view)).toContain("I couldn't send it.");
  expect(text(view)).not.toContain("Thinking…");

  // tools only, no words: nothing left to wait for once it's over
  const toolsOnly = { ...failed, text: "" };
  await act(async () => view.update(home({ status: "idle", messages: [ask, toolsOnly] })));
  expect(text(view)).toContain("send_message");
  expect(text(view)).not.toContain("Thinking…");
  await act(async () => view.unmount());
});
