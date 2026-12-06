import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("../components/ResponseRenderer", () => ({ default: ({ text }) => <span>{text}</span> }));
vi.mock("../components/Sheet", () => ({
  default: ({ open, children }) => (open ? <section>{children}</section> : null),
}));
import PhoneHome, { Composer } from "./PhoneHome";
import { greeting, weatherLine } from "./homeData";

const text = (view) => JSON.stringify(view.toJSON());
function FakeOrb({ onClick, label }) {
  return <button type="button" className="orb" onClick={onClick} aria-label={label} />;
}

it("says the weather as a sentence that reads right for every kind of condition", () => {
  const w = (condition) => weatherLine({ temp: 24.6, condition, location: "Mumbai, Maharashtra" });
  expect(w("overcast")).toBe("It's 25° and overcast in Mumbai.");
  expect(w("light rain")).toBe("It's 25° in Mumbai, with light rain.");
  expect(w("thunderstorm")).toBe("It's 25° in Mumbai, with thunderstorms.");
  expect(weatherLine({ temp: 3, condition: "—", location: "—" })).toBe("It's 3°.");
  expect(weatherLine({ temp: null })).toBe("");
  expect(weatherLine(undefined)).toBe("");
});

it("says the same weather in Italian, with the conditions translated", () => {
  const w = (condition) =>
    weatherLine({ temp: 24.6, condition, location: "Milano, Lombardia" }, "it");
  expect(w("overcast")).toBe("Sono 25° e coperto a Milano.");
  expect(w("light rain")).toBe("Sono 25° a Milano, con pioggia leggera.");
  expect(w("thunderstorm")).toBe("Sono 25° a Milano, con temporale.");
  expect(weatherLine({ temp: 3, condition: "—", location: "—" }, "it")).toBe("Sono 3°.");
});

it("greets in the language asked for, and in English by default", () => {
  expect(greeting(9, "it")).toBe("Buongiorno");
  expect(greeting(14, "it")).toBe("Buon pomeriggio");
  expect(greeting(21, "it")).toBe("Buonasera");
  expect(greeting(9)).toBe("Good morning");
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

it("opens in Italian once Italian is the chosen language", async () => {
  const store = new Map([["jarvis.android.language.v1", "it"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  });
  let view;
  try {
    await act(async () => {
      view = create(<PhoneHome status="idle" messages={[]} onAsk={vi.fn()} runAction={vi.fn()} />);
    });
    const said = text(view);
    expect(said).toMatch(/Buongiorno|Buon pomeriggio|Buonasera/);
    // The default appellativo is Italian too, and the suggestions are the Italian ones.
    expect(said).toContain("signore");
    expect(said).toContain("Cosa posso fare per te?");
    expect(said).toContain("Accendi la torcia");
  } finally {
    await act(async () => view?.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens on the greeting, then shows what was asked here and the answers", async () => {
  const restored = [
    { role: "user", text: "yesterday's question" },
    { role: "jarvis", text: "Yesterday's answer." },
    { role: "user", text: "and another" },
    { role: "jarvis", text: "Another old answer." },
  ];
  const home = (props) => (
    <PhoneHome status="idle" messages={[]} onAsk={vi.fn()} runAction={vi.fn()} {...props} />
  );
  let view;
  await act(async () => {
    view = create(home());
  });
  // the saved chat arrives after the screen opens: still the greeting
  await act(async () => view.update(home({ messages: restored })));
  expect(text(view)).toContain("Good");
  expect(text(view)).not.toContain("old answer");

  // an instant command answers without the status ever leaving idle
  const asked = [...restored, { role: "user", text: "what time is it" }];
  await act(async () => view.update(home({ status: "thinking", messages: asked })));
  expect(text(view)).toContain("what time is it");
  expect(text(view)).toContain("Thinking…");
  const answered = [...asked, { role: "jarvis", text: "It's 8:20 AM." }];
  await act(async () => view.update(home({ messages: answered })));
  expect(text(view)).toContain("It's 8:20 AM.");

  // a follow-up keeps what it follows on screen (it used to vanish)
  const followed = [
    ...answered,
    { role: "user", text: "and the date?" },
    { role: "jarvis", text: "Sunday the 30th." },
  ];
  await act(async () => view.update(home({ messages: followed })));
  expect(text(view)).toContain("It's 8:20 AM.");
  expect(text(view)).toContain("Sunday the 30th.");
  expect(text(view)).not.toContain("old answer");

  const clear = view.root.findAll((n) => n.type === "button" && n.children.includes("Clear"))[0];
  await act(async () => clear.props.onClick());
  expect(text(view)).not.toContain("It's 8:20 AM.");
  expect(text(view)).not.toContain("Sunday the 30th.");
  expect(text(view)).toContain("Good");

  // a new chat replaces the list: back to the greeting, then the next request shows
  const fresh = [{ role: "jarvis", text: "Standing by." }];
  await act(async () => view.update(home({ messages: fresh })));
  expect(text(view)).toContain("Good");
  await act(async () =>
    view.update(
      home({
        messages: [...fresh, { role: "user", text: "hello" }, { role: "jarvis", text: "Hi." }],
      }),
    ),
  );
  expect(text(view)).toContain("Hi.");
  await act(async () => view.unmount());
});

it("a saved chat of one exchange, restored at launch, stays off the home", async () => {
  const home = (props) => (
    <PhoneHome status="idle" messages={[]} onAsk={vi.fn()} runAction={vi.fn()} {...props} />
  );
  const saved = [
    { role: "user", text: "yesterday's question", finalized: true },
    { role: "jarvis", text: "Yesterday's answer.", finalized: true },
  ];
  let view;
  await act(async () => {
    view = create(home());
  });
  await act(async () => view.update(home({ messages: saved })));
  expect(text(view)).toContain("Good");
  const asked = [...saved, { role: "user", text: "what time is it" }];
  await act(async () =>
    view.update(home({ messages: [...asked, { role: "jarvis", text: "It's 8:20 AM." }] })),
  );
  expect(text(view)).toContain("It's 8:20 AM.");
  expect(text(view)).not.toContain("Yesterday's answer.");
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
