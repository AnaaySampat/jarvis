import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
vi.mock("../hooks/useAndroidBack", () => ({ useAndroidBack: () => {} }));
vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("../components/ResponseRenderer", () => ({ default: ({ text }) => <span>{text}</span> }));
vi.mock("../components/Sheet", () => ({
  default: ({ open, children }) => (open ? <section>{children}</section> : null),
}));
import PhoneHome, { Composer, Rise } from "./PhoneHome";
import { weatherLine } from "./homeData";
import { chatThread, homeView } from "./homeView";
import { wmo } from "../brain/wmoCodes";

const text = (view) => JSON.stringify(view.toJSON());
const NO_FEED = { lines: ["Good evening."], needs: [], task: null };
/** The home as HudApp hands it over: what shows is homeView's answer. */
function Home({ status = "idle", messages = [], feed, resting, typing, ...props }) {
  const thread = chatThread(messages);
  return (
    <PhoneHome
      status={status}
      thread={thread}
      view={homeView({ status, thread, resting, typing })}
      feed={{ ...NO_FEED, ...feed }}
      onAsk={vi.fn()}
      runAction={vi.fn()}
      {...props}
    />
  );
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
    view = create(<Composer status="idle" onSend={vi.fn()} onListen={vi.fn()} onWarm={onWarm} />);
  });
  await act(async () => view.root.findByProps({ "aria-label": "Ask JARVIS" }).props.onFocus());
  expect(onWarm).toHaveBeenCalledOnce();
});

// The bar's one button replaced the orb, the ask-bar mic and the tab-bar mic.
it("talks with the orb, sends what's typed, and stops while busy", async () => {
  const fns = { onSend: vi.fn(), onListen: vi.fn(), onStop: vi.fn() };
  const bar = (props) => <Composer status="idle" {...fns} {...props} />;
  let view;
  await act(async () => {
    view = create(bar());
  });
  const go = () =>
    view.root.find((n) => n.type === "button" && /ph-go/.test(n.props.className || ""));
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
  // Something typed adds Send; it never takes Stop away.
  const ends = view.root.findAll((n) => n.type === "button" && n.props["aria-label"]);
  expect(ends.map((n) => n.props["aria-label"])).toEqual(["Stop", "Send"]);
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
    view = create(<Composer status="thinking" busy onSend={onSend} />);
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
  const fns = { onOpenChat: vi.fn(), onOpenHistory: vi.fn() };
  const home = (props) => <Home {...fns} {...props} />;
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
    onOpenRoutines: vi.fn(),
  };
  const bar = (m = more) => <Composer status="idle" onSend={vi.fn()} onListen={vi.fn()} more={m} />;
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
  expect(more.onOpenRoutines).toHaveBeenCalledOnce();

  // while it's on, a chip in the bar says so and turns it off
  await act(async () => view.update(bar({ ...more, searchNext: true })));
  expect(view.root.findByProps({ "aria-label": "Ask JARVIS" }).props.placeholder).toBe(
    "Search for…",
  );
  await act(async () => button(/Turn it off/).props.onClick());
  expect(more.onSearchNext).toHaveBeenLastCalledWith(false);
  await act(async () => view.unmount());
});

// Only a table, or only code, has no words to say aloud, and the home showed nothing at all.
it("shows an answer that is only a visual", async () => {
  const home = (props) => <Home {...props} />;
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
  const home = (props) => <Home status="working" onStopTask={onStopTask} {...props} />;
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

// The steps say what the running task is doing; its tool row would say it again.
it("shows a running task as its steps, and its tool row once it's over", async () => {
  const ask = { role: "user", text: "Add an alarm for 7" };
  const row = { id: "t1", title: "Phone task", input: "", at: 1, startedAt: 1 };
  const other = { ...row, id: "t0", tool: "get_weather", title: "Weather", state: "completed" };
  const reply = (state, more) => ({
    role: "jarvis",
    text: "",
    toolActivity: [other, { ...row, tool: "phone_task", state }],
    ...more,
  });
  const task = {
    goal: "add an alarm for 7",
    app: "Clock",
    steps: [
      { text: "Open Clock", state: "done" },
      { text: "Tap “Add alarm”", state: "done" },
      { text: "Type “7”", state: "done" },
    ],
  };
  let view;
  await act(async () => {
    view = create(<Home status="working" messages={[ask, reply("running")]} feed={{ task }} />);
  });
  const named = (c) => view.root.findAll((n) => n.type === "b" && n.props.className === c);
  expect(named("ph-key").map((n) => n.children.join(""))).toEqual(["Add alarm"]);
  expect(named("ph-typed").map((n) => n.children.join(""))).toEqual(["7"]);
  expect(text(view)).toContain("Working in Clock…");
  expect(text(view)).toContain("get_weather");
  expect(text(view)).not.toContain("phone_task");

  // Between steps, or before the first one, the row is all there is to see.
  const first = { ...task, steps: [] };
  await act(async () =>
    view.update(
      <Home status="working" messages={[ask, reply("running")]} feed={{ task: first }} />,
    ),
  );
  expect(text(view)).toContain("phone_task");
  await act(async () =>
    view.update(<Home messages={[ask, reply("failed", { finalized: true })]} />),
  );
  expect(text(view)).toContain("phone_task");
  await act(async () => view.unmount());
});

it("shows what waits for an answer whatever else is on screen", async () => {
  const open = vi.fn();
  const needs = [{ id: "d1", kind: "waiting", title: "Send to Nina?", left: 0.5, open }];
  for (const s of [
    {},
    { typing: true },
    { status: "listening" },
    { status: "working" },
    { status: "thinking", messages: [{ role: "user", text: "hi" }] },
  ]) {
    let view;
    await act(async () => {
      view = create(<Home {...s} feed={{ needs }} />);
    });
    const card = view.root.findAll((n) => n.type === "button" && n.props.className === "ph-card");
    expect(card, JSON.stringify(s)).toHaveLength(1);
    await act(async () => view.unmount());
  }
});

it("keeps a task from elsewhere apart from the conversation above it", async () => {
  const messages = [
    { role: "user", text: "what time is it" },
    { role: "jarvis", text: "It's 8:20 AM.", finalized: true },
  ];
  const task = { goal: "Back up the photos", steps: [{ text: "Open the folder", state: "done" }] };
  let view;
  await act(async () => {
    view = create(<Home status="working" apart messages={messages} feed={{ task }} />);
  });
  const own = view.root.find((n) => n.props.className === "ph-apart");
  expect(own.findByType("p").children.join("")).toBe("Back up the photos");
  expect(view.root.findAll((n) => n.props.className === "ph-steps")).toHaveLength(1);
  expect(text(view)).toContain("Open chat"); // the answer above it is still a finished one
  await act(async () => view.unmount());
});

it("shows the steps around the one it is on, and says how each went", async () => {
  const steps = (now) =>
    Array.from({ length: 7 }, (_, i) => ({
      text: `Step ${i + 1}`,
      state: i < now ? "done" : i === now ? "now" : "todo",
    }));
  let view;
  await act(async () => {
    view = create(<Home status="working" feed={{ task: { goal: "Plan", steps: steps(0) } }} />);
  });
  const current = () => view.root.findAll((n) => n.props["aria-current"] === "step");
  const shown = (n) => text(view).includes(`"Step ${n}"`);
  expect(current()).toHaveLength(1);
  expect([shown(1), shown(4), shown(5)]).toEqual([true, true, false]);
  expect(text(view)).toContain("3 after this");
  await act(async () =>
    view.update(<Home status="working" feed={{ task: { goal: "Plan", steps: steps(4) } }} />),
  );
  expect([shown(2), shown(3), shown(5), shown(6), shown(7)]).toEqual([
    false,
    true,
    true,
    true,
    false,
  ]);
  const failed = [{ text: "Tap “Snooze”", state: "failed" }];
  await act(async () =>
    view.update(<Home status="working" feed={{ task: { goal: "Plan", steps: failed } }} />),
  );
  expect(text(view)).toContain("Didn’t work");
  await act(async () => view.unmount());
});

it("offers no tap that would do nothing while “Hey Jarvis” is recording", async () => {
  let view;
  await act(async () => {
    view = create(
      <>
        <Home status="listening" bySelf />
        <Composer status="listening" bySelf orbHere={false} onCancelListen={vi.fn()} />
      </>,
    );
  });
  const names = view.root.findAll((n) => n.type === "button").map((n) => n.children.join(""));
  expect(names).toEqual(["Cancel"]);
  expect(text(view)).not.toContain("Tap me");
  await act(async () => view.unmount());
});

it("cancels while listening, from the bar", async () => {
  const onCancelListen = vi.fn();
  let view;
  await act(async () => {
    view = create(<Composer status="listening" onCancelListen={onCancelListen} orbHere={false} />);
  });
  const cancel = view.root.findAll((n) => n.type === "button" && n.children.includes("Cancel"));
  await act(async () => cancel[0].props.onClick());
  expect(onCancelListen).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

// The orb is one drawing: it may have one place at a time, in the home or in the bar.
it("gives the orb exactly one place in every state", async () => {
  const ask = { role: "user", text: "what time is it" };
  const reply = { role: "jarvis", text: "It's 8:20 AM.", finalized: true };
  const states = [
    { status: "idle" },
    { status: "idle", typing: true },
    { status: "listening" },
    { status: "working" },
    { status: "thinking", messages: [ask] },
    { status: "speaking", messages: [ask, reply] },
    { status: "idle", messages: [ask, reply] },
    { status: "listening", messages: [ask, reply] },
    { status: "idle", messages: [ask, reply], resting: true },
  ];
  for (const s of states) {
    const at = homeView({ ...s, thread: chatThread(s.messages) });
    let view;
    await act(async () => {
      view = create(
        <>
          <Home {...s} />
          {at.rise && <Rise listening={s.status === "listening"} />}
          <Composer
            status={s.status}
            busy={!["idle", "listening"].includes(s.status)}
            orbHere={at.name === "chat" && !at.rise}
          />
        </>,
      );
    });
    const places = view.root.findAll((n) => typeof n.type === "string" && n.props["data-orb"]);
    expect(
      places.map((n) => n.props["data-orb"]),
      JSON.stringify(s),
    ).toHaveLength(1);
    await act(async () => view.unmount());
  }
});

it("puts what needs you on one card, and a list behind it when there's more", async () => {
  const wait = {
    id: "d1",
    kind: "waiting",
    title: "Message to Nina",
    detail: "9 min left",
    left: 0.6,
    open: vi.fn(),
  };
  const fix = {
    id: "s1",
    kind: "setup",
    title: "App control is off",
    detail: "Allow",
    left: null,
    open: vi.fn(),
  };
  const onCheckSetup = vi.fn();
  let view;
  const cards = () =>
    view.root.findAll((n) => n.type === "button" && n.props.className === "ph-card");
  await act(async () => {
    view = create(<Home feed={{ needs: [fix] }} onCheckSetup={onCheckSetup} />);
  });
  await act(async () => cards()[0].props.onClick());
  expect(fix.open).toHaveBeenCalledOnce();
  const check = view.root.findAll(
    (n) => n.type === "button" && n.children.includes("Check everything else too"),
  );
  await act(async () => check[0].props.onClick());
  expect(onCheckSetup).toHaveBeenCalledOnce();

  await act(async () => view.update(<Home feed={{ needs: [wait, fix] }} />));
  expect(text(view)).toContain("And one other thing needs you");
  await act(async () => cards()[0].props.onClick());
  expect(wait.open).not.toHaveBeenCalled(); // the list opened
  await act(async () => cards()[1].props.onClick());
  expect(wait.open).toHaveBeenCalledOnce();

  // Over a conversation only what waits for an answer, not the setup.
  const messages = [
    { role: "user", text: "hi" },
    { role: "jarvis", text: "Hi.", finalized: true },
  ];
  await act(async () => view.update(<Home feed={{ needs: [wait, fix] }} messages={messages} />));
  expect(text(view)).toContain("Message to Nina");
  expect(text(view)).not.toContain("App control is off");
  await act(async () => view.unmount());
});

it("offers things to say when the ask box opens, and the way back to an old chat", async () => {
  const fns = { onAsk: vi.fn(), onCloseTyping: vi.fn(), onShowChat: vi.fn(), onOpenIdeas: vi.fn() };
  const messages = [
    { role: "user", text: "yesterday's question" },
    { role: "jarvis", text: "Yesterday's answer.", finalized: true },
  ];
  let view;
  const button = (re) =>
    view.root.findAll((n) => n.type === "button" && re.test(JSON.stringify(words(n))))[0];
  const words = (n) => (typeof n === "string" ? n : n.children.map(words).join(""));
  await act(async () => {
    view = create(<Home typing routines={[{ name: "movie night" }]} {...fns} />);
  });
  expect(text(view)).toContain("Movie night");
  await act(async () => button(/flashlight/).props.onClick());
  expect(fns.onAsk).toHaveBeenCalledWith("Turn on the flashlight");
  expect(fns.onCloseTyping).toHaveBeenCalledOnce();
  await act(async () => button(/More things/).props.onClick());
  expect(fns.onOpenIdeas).toHaveBeenCalledOnce();

  await act(async () => view.update(<Home resting messages={messages} {...fns} />));
  expect(text(view)).not.toContain("Yesterday's answer.");
  await act(async () => button(/Back to/).props.onClick());
  expect(fns.onShowChat).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("shows a task's newest steps, and says how many came before", async () => {
  const steps = Array.from({ length: 9 }, (_, i) => ({
    text: `Step ${i + 1}`,
    state: i < 8 ? "done" : "now",
  }));
  let view;
  await act(async () => {
    view = create(<Home status="working" feed={{ task: { goal: "Tidy the photos", steps } }} />);
  });
  expect(text(view)).toContain("Tidy the photos");
  expect(text(view)).toContain("5 before this");
  expect(text(view)).not.toContain('"Step 5"');
  expect(text(view)).toContain('"Step 9"');
  await act(async () => view.unmount());
});

// Seen means the phone won't ring for it: only what is really on screen counts.
it("tells what was noticed as seen once it shows, each once", async () => {
  const need = (id) => ({
    id,
    kind: "notice",
    title: id,
    detail: "",
    open: vi.fn(),
    seen: vi.fn(),
  });
  const [one, two] = [need("One"), need("Two")];
  const home = (needs) => <Home feed={{ needs }} />;
  let view;
  await act(async () => {
    view = create(home([one, two]));
  });
  await act(async () => view.update(home([one, two])));
  // The card names the first and says there is one more: neither has been read.
  expect(one.seen).not.toHaveBeenCalled();
  expect(two.seen).not.toHaveBeenCalled();
  const card = view.root.find(
    (n) => n.type === "button" && /ph-card/.test(n.props.className || ""),
  );
  await act(async () => card.props.onClick());
  expect(one.seen).toHaveBeenCalledOnce();
  expect(two.seen).toHaveBeenCalledOnce();
  await act(async () => view.unmount());

  // Covered: the home has it, but nobody sees it. It counts when the cover goes.
  const under = { ...need("Three"), seen: undefined };
  await act(async () => {
    view = create(home([under]));
  });
  const three = need("Three");
  await act(async () => view.update(home([three])));
  expect(three.seen).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});
