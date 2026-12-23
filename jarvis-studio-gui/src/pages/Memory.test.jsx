import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const setLesson = vi.hoisted(() => vi.fn(() => true));
vi.mock("../brain/proof", () => ({ setLesson }));
const digest = vi.hoisted(() => ({ digestEnabled: () => false, setDigestEnabled: vi.fn() }));
vi.mock("../brain/memory/digest", () => digest);
const profile = vi.hoisted(() => ({
  ABOUT_MAX: 2000,
  PERSONALITY_MAX: 1200,
  PERSONALITY_PRESETS: [{ name: "Brief", text: "Short answers." }],
  loadProfile: vi.fn(() => ({ about: "", personality: "" })),
  saveProfile: vi.fn((p) => ({ ok: true, summary: "", profile: p })),
}));
vi.mock("../brain/memory/profile", () => profile);
vi.mock("../components/Sheet", () => import("./sheetForTests"));
import Memory from "./Memory";
import { button, field, words } from "./readForTests";

const NOW = new Date(2026, 11, 23, 12).getTime();
const memory = (over = {}) => ({
  now: NOW,
  facts: [
    { id: "f1", text: "I live in Mumbai" },
    { id: "f2", text: "I’m allergic to peanuts", ts: NOW - 864e5 },
  ],
  phrasings: [{ id: "p1", said: "lights out", does: "turn Do Not Disturb on", learned: true }],
  choices: [{ id: "c1", said: "sam", name: "Sam Reed" }],
  lessons: [
    { id: "l1", where: "Clock", line: "Scroll first.", model: "", because: 3, state: "proposed" },
  ],
  approvals: [{ id: "a1", label: "Calls to Dad", yes: 14, no: 0, streak: 14, ts: NOW }],
  ...over,
});
const calls = () => ({ onForget: vi.fn(), onRemember: vi.fn(), onMemoryChanged: vi.fn() });
const show = async (over, props = {}) => {
  let view;
  await act(async () => {
    view = create(
      <Memory open memory={over === null ? null : memory(over)} {...calls()} {...props} />,
    );
  });
  return view;
};
const press = (view, name) => act(async () => button(view, name).props.onClick());
const type = (view, label, value) =>
  act(async () => field(view, label).props.onChange({ target: { value } }));
const submit = (view) =>
  act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
beforeEach(() => vi.clearAllMocks());

it("forgets a fact only from its sheet, and says it goes on the PC too when one is paired", async () => {
  const onForget = vi.fn();
  const view = await show({}, { onForget, pcPaired: true });
  await press(view, "I’m allergic to peanuts");
  expect(onForget).not.toHaveBeenCalled();
  expect(words(view)).toContain(
    "since yesterday. Forgetting it is permanent, here and on your PC.",
  );
  await press(view, "Forget it");
  expect(onForget).toHaveBeenCalledWith("fact", "f2");
});

it("keeps what is typed, and nothing when nothing was", async () => {
  const onRemember = vi.fn();
  const view = await show({ facts: [] }, { onRemember });
  expect(words(view)).toContain("Nothing else yet.");
  await press(view, "Tell me something");
  await submit(view);
  expect(onRemember).not.toHaveBeenCalled();
  await type(view, "Something to remember", "  I take the 8:22 ");
  await submit(view);
  expect(onRemember).toHaveBeenCalledWith("I take the 8:22");
});

it.each([
  ["“Lights out” means", "phrasing", "p1"],
  ["“Sam” means", "contactChoice", "c1"],
  ["Clock: Scroll first.", "lesson", "l1"],
  ["Calls to Dad", "approval", "a1"],
])("forgets what it learned: %s", async (name, kind, id) => {
  const onForget = vi.fn();
  const view = await show({}, { onForget });
  await press(view, "What I’ve learned");
  const plain = name.replace(/[“”]/g, "");
  await press(view, plain);
  await press(view, "Forget it");
  expect(onForget).toHaveBeenCalledWith(kind, id);
});

it("turns a lesson on, and says so when that didn't save", async () => {
  const onMemoryChanged = vi.fn();
  const view = await show({}, { onMemoryChanged });
  await press(view, "What I’ve learned");
  expect(words(view)).toContain("It went wrong 3 times. Off until you turn it on.");
  setLesson.mockReturnValueOnce(false);
  await press(view, "Keep in mind: Scroll first.");
  expect(words(view)).toContain("That didn’t change.");
  expect(onMemoryChanged).not.toHaveBeenCalled();
  await press(view, "Keep in mind: Scroll first.");
  expect(setLesson).toHaveBeenLastCalledWith("l1", "on");
  expect(onMemoryChanged).toHaveBeenCalled();
});

it("counts what the user usually answers without calling it a rule", async () => {
  const at = (yes, no, streak) => ({ id: "a", label: "x", yes, no, streak, ts: NOW });
  for (const [a, says] of [
    [at(14, 0, 14), "Yes, 14 in a row"],
    [at(31, 2, 1), "Yes to 31 of 33"],
    [at(0, 1, 0), "No, once"],
  ]) {
    const view = await show({ approvals: [a] });
    await press(view, "What I’ve learned");
    expect(words(view)).toContain(says);
    expect(words(view)).toContain("I still ask every time.");
  }
});

it("offers a search once there is a lot, across both tabs", async () => {
  expect(button(await show(), "Search Memory")).toBeUndefined();
  const facts = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, text: `Fact number ${i}` }));
  const view = await show({ facts });
  expect(words(view)).toContain("Show 20 more");
  expect(words(view)).not.toContain("Fact number 3I");
  await press(view, "Search Memory");
  await type(view, "Search Memory", "lights");
  expect(words(view)).toContain("turn Do Not Disturb on");
  expect(words(view)).not.toContain("Fact number");
  await type(view, "Search Memory", "zebra");
  expect(words(view)).toContain("I have nothing with “zebra” in it.");
});

it("saves about you without touching the personality, and shows why it couldn't", async () => {
  profile.loadProfile.mockReturnValue({ about: "", personality: "Short answers." });
  const view = await show();
  expect(words(view)).toContain("PersonalityBrief");
  await press(view, "Tell me about yourself");
  await type(view, "About you", "I’m a nurse.");
  profile.saveProfile.mockReturnValueOnce({ ok: false, summary: "Storage is full." });
  await press(view, "Save");
  expect(words(view)).toContain("Storage is full.");
  await press(view, "Save");
  expect(profile.saveProfile).toHaveBeenLastCalledWith({
    about: "I’m a nurse.",
    personality: "Short answers.",
  });
});

it("turns the nightly digest on, and reads nothing while it's closed or loading", async () => {
  const view = await show();
  await act(async () => view.root.findByProps({ role: "switch" }).props.onClick());
  expect(digest.setDigestEnabled).toHaveBeenCalledWith(true);
  expect(words(await show(null))).toContain("Reading my memory…");
  let closed;
  await act(async () => (closed = create(<Memory open={false} />)));
  expect(closed.toJSON()).toBeNull();
});
