import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../hooks/useAndroidBack", () => ({ useAndroidBack: vi.fn() }));
import AssistSheet, { CLOSE_AFTER_MS, IDLE_CLOSE_MS } from "./AssistSheet";
import { clearScreen, screenFile, setScreen } from "../brain/assistScreen";

let view;
const old = [{ role: "jarvis", text: "An earlier answer" }];
const answer = [
  ...old,
  { role: "user", text: "Turn on the flashlight" },
  { role: "jarvis", text: "**Flashlight** on." },
];
const sheet = (props) => (
  <AssistSheet status="idle" messages={old} onListen={vi.fn()} onStop={vi.fn()} {...props} />
);
const text = () => JSON.stringify(view.toJSON());
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  await act(async () => view?.unmount());
  clearScreen();
  vi.useRealTimers();
});

it("shows only this request, then steps back once it has been answered", async () => {
  const onClose = vi.fn();
  await act(async () => {
    view = create(sheet({ status: "listening", onClose }));
  });
  expect(text()).toContain("Listening…");
  expect(text()).not.toContain("An earlier answer");
  await act(async () => view.update(sheet({ status: "thinking", onClose })));
  await act(async () => view.update(sheet({ status: "speaking", messages: answer, onClose })));
  expect(text()).toContain("Flashlight on.");
  await act(async () => vi.advanceTimersByTime(CLOSE_AFTER_MS * 2));
  expect(onClose).not.toHaveBeenCalled(); // still talking
  await act(async () => view.update(sheet({ messages: answer, onClose })));
  await act(async () => vi.advanceTimersByTime(CLOSE_AFTER_MS));
  expect(onClose).toHaveBeenCalledWith(false);
});

it("points at the app for an answer it can't show, and never shows its JSON", async () => {
  const replied = async (reply) => {
    await act(async () => {
      view = create(sheet({ status: "thinking" }));
    });
    const messages = [...old, { role: "user", text: "a table of fruit" }, reply];
    await act(async () => view.update(sheet({ messages })));
    const shown = text();
    await act(async () => view.unmount());
    return shown;
  };
  const table = '[TABLE]{"columns":["Fruit"],"rows":[["Apples"]]}[/TABLE]';
  for (const only of [table, "```js\nconst a = 1;\n```"]) {
    const shown = await replied({ role: "jarvis", text: only });
    expect(shown).toContain("Open JARVIS to see it.");
    expect(shown).not.toContain("Fruit");
  }
  expect(await replied({ role: "jarvis", text: `Here you go.\n${table}` })).toContain(
    '"Here you go."',
  );
  expect(await replied({ role: "jarvis", text: "" })).toContain("Done.");
});

it("stays up while a prompt waits and after a touch", async () => {
  const onClose = vi.fn();
  await act(async () => {
    view = create(sheet({ status: "thinking", onClose }));
  });
  await act(async () => view.update(sheet({ messages: answer, prompt: true, onClose })));
  await act(async () => vi.advanceTimersByTime(IDLE_CLOSE_MS * 3));
  await act(async () => view.root.findByProps({ role: "dialog" }).props.onPointerDown());
  await act(async () => view.update(sheet({ messages: answer, onClose })));
  await act(async () => vi.advanceTimersByTime(IDLE_CLOSE_MS * 3));
  expect(onClose).not.toHaveBeenCalled();
});

it("steps back when nothing was asked, but not over a warning", async () => {
  const onClose = vi.fn();
  await act(async () => {
    view = create(sheet({ status: "listening", onClose }));
  });
  await act(async () => vi.advanceTimersByTime(IDLE_CLOSE_MS * 2));
  await act(async () => view.update(sheet({ onClose })));
  await act(async () => vi.advanceTimersByTime(IDLE_CLOSE_MS - 100));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(100));
  expect(onClose).toHaveBeenCalledWith(false);

  const stay = vi.fn();
  await act(async () =>
    view.update(sheet({ warnings: [{ id: 1, text: "Add a Groq key" }], onClose: stay })),
  );
  await act(async () => vi.advanceTimersByTime(IDLE_CLOSE_MS * 3));
  expect(stay).not.toHaveBeenCalled();
});

it("ignores a conversation restored before the request goes out", async () => {
  const onClose = vi.fn();
  await act(async () => {
    view = create(sheet({ status: "listening", messages: [], onClose }));
  });
  await act(async () => view.update(sheet({ status: "listening", messages: answer, onClose })));
  expect(text()).not.toContain("Flashlight on.");
  const next = [...answer, { role: "user", text: "Thanks" }, { role: "jarvis", text: "Anytime." }];
  await act(async () => view.update(sheet({ status: "thinking", messages: answer, onClose })));
  await act(async () => view.update(sheet({ status: "speaking", messages: next, onClose })));
  expect(text()).toContain("Anytime.");
  expect(text()).not.toContain("Flashlight on.");
  expect(onClose).not.toHaveBeenCalled();
});

it("opens the whole app on request and shows a warning raised while it was up", async () => {
  const onClose = vi.fn();
  await act(async () => {
    view = create(sheet({ warnings: [{ id: 1, text: "Old warning" }], onClose }));
  });
  await act(async () =>
    view.update(
      sheet({
        warnings: [
          { id: 1, text: "Old warning" },
          { id: 2, text: "Add a Groq key" },
        ],
        onClose,
      }),
    ),
  );
  expect(text()).toContain("Add a Groq key");
  expect(text()).not.toContain("Old warning");
  const open = view.root.findAllByType("button").find((b) => b.children.includes("Open JARVIS"));
  await act(async () => open.props.onClick());
  expect(onClose).toHaveBeenCalledWith(true);
});

it("shows the app it reads, and a tap stops sending what's on screen", async () => {
  await act(async () => {
    view = create(sheet({ status: "listening", onClose: vi.fn() }));
  });
  expect(text()).not.toContain("Reading");
  await act(async () => setScreen({ app: "com.google.android.gm", label: "Gmail", text: "Hi" }));
  expect(text()).toContain("Reading: Gmail");
  expect(screenFile()).toEqual({ name: "Gmail", kind: "screen", text: "Hi" });
  const chip = view.root.findByProps({ className: "as-screen is-on" });
  await act(async () => chip.props.onClick());
  expect(text()).toContain("Not reading Gmail");
  expect(screenFile()).toBeUndefined();
  await act(async () => clearScreen());
  expect(text()).not.toContain("Gmail");
});

it("sees a warning that arrives after older ones expired, and a repeat of one already up", async () => {
  const onClose = vi.fn();
  const up = [
    { id: 1, text: "Old one" },
    { id: 2, text: "Old two" },
  ];
  await act(async () => {
    view = create(sheet({ warnings: up, onClose }));
  });
  // Both expire, then one new arrives: fewer than at the start, but new.
  await act(async () => view.update(sheet({ warnings: [{ id: 3, text: "Mic blocked" }], onClose })));
  expect(text()).toContain("Mic blocked");
  // A repeat of a warning already up comes back under a new id (useWarnings).
  await act(async () => view.update(sheet({ warnings: [{ id: 4, text: "Old one", count: 2 }], onClose })));
  expect(text()).toContain("Old one");
});

it("steps back after a request that heard nothing (no question, no answer)", async () => {
  const onClose = vi.fn();
  await act(async () => {
    view = create(sheet({ status: "listening", onClose }));
  });
  await act(async () => view.update(sheet({ status: "thinking", onClose }))); // transcribing
  await act(async () => view.update(sheet({ onClose }))); // nothing came of it
  await act(async () => vi.advanceTimersByTime(IDLE_CLOSE_MS));
  expect(onClose).toHaveBeenCalledWith(false);
});

it("leaves a long answer up long enough to read", async () => {
  // 200 characters: 1.5 s + 50 ms each = 11.5 s (5 s at least, 15 s at most).
  const onClose = vi.fn();
  const long = [...old, { role: "user", text: "Read me the news" }, { role: "jarvis", text: "x".repeat(200) }];
  await act(async () => {
    view = create(sheet({ status: "thinking", onClose }));
  });
  await act(async () => view.update(sheet({ messages: long, onClose })));
  await act(async () => vi.advanceTimersByTime(CLOSE_AFTER_MS));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(11_500 - CLOSE_AFTER_MS));
  expect(onClose).toHaveBeenCalledWith(false);
});
