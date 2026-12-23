/* A key is saved only after its service took it, is never dropped without asking, and the
   web-grounded estimate runs from its button alone. */
import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { button, words } from "../readForTests";

const checkKey = vi.hoisted(() => vi.fn());
vi.mock("../../components/Sheet", () => import("../sheetForTests"));
vi.mock("../../brain/providers/models", () => ({ checkKey }));
const snapshot = vi.hoisted(() => vi.fn(() => ({ benched: [], remaining: {} })));
vi.mock("../../brain/quota", () => ({ snapshot, clear: vi.fn() }));

const { KeyPage, LimitsPage, ModelsPage } = await import("./Models");
const { keysLine, leftNow, restingModels, until } = await import("./services");

const press = (view, name) => act(async () => button(view, name).props.onClick());
async function show(el) {
  let view;
  await act(async () => (view = create(el)));
  return view;
}
const paste = (view, value) =>
  act(async () => view.root.findByType("textarea").props.onChange({ target: { value } }));
const submit = (view) =>
  act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));

beforeEach(() => {
  checkKey.mockReset();
  snapshot.mockReturnValue({ benched: [], remaining: {} });
});

it("doesn't save a key its service refused, and keeps it to be put right", async () => {
  checkKey.mockResolvedValue("rejected");
  const onSave = vi.fn(async () => true);
  const view = await show(<KeyPage open about="groq" sysInfo={{}} onSave={onSave} />);
  await paste(view, "gsk_wrong");
  await submit(view);
  expect(checkKey).toHaveBeenCalledWith("groq", "gsk_wrong");
  expect(onSave).not.toHaveBeenCalled();
  expect(words(view)).toContain("Groq didn't accept this key");
  expect(view.root.findByType("textarea").props.value).toBe("gsk_wrong");
  await act(async () => view.unmount());
});

it("saves one that works, and one nobody could check, and says which", async () => {
  for (const [state, says] of [
    ["ok", "It works."],
    ["unverified", "I couldn’t reach the service to test it"],
  ]) {
    checkKey.mockResolvedValue(state);
    const onSave = vi.fn(async () => true);
    const view = await show(<KeyPage open about="gemini" sysInfo={{}} onSave={onSave} />);
    await paste(view, " AIza_one \nAIza_two");
    await submit(view);
    expect(onSave).toHaveBeenCalledWith({ gemini_api_key: "AIza_one\nAIza_two" });
    expect(words(view)).toContain(says);
    expect(view.root.findByType("textarea").props.value).toBe("");
    await act(async () => view.unmount());
  }
});

it("asks before leaving a pasted key behind, and before removing a saved one", async () => {
  const [onSave, onClose] = [vi.fn(async () => true), vi.fn()];
  const view = await show(
    <KeyPage
      open
      about="groq"
      sysInfo={{ has_groq_key: true }}
      onSave={onSave}
      onClose={onClose}
    />,
  );
  await press(view, "Remove");
  await press(view, "Remove it");
  expect(onSave).toHaveBeenCalledWith({ groq_api_key: "" });
  await paste(view, "gsk_x");
  await act(async () => view.root.findAllByProps({ "aria-label": "Close" })[0].props.onClick());
  expect(onClose).not.toHaveBeenCalled();
  await press(view, "Leave");
  expect(onClose).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("ranks again only when asked to", async () => {
  const onRerankModels = vi.fn();
  const sysInfo = {
    routing: {
      models: [
        { provider: "groq", model: "m1", tier: "fast", score: 9, source: "llm", tools: false },
      ],
    },
  };
  snapshot.mockReturnValue({ benched: [], remaining: { "groq\u001fm1\u001fk": 412 } });
  const view = await show(<LimitsPage open sysInfo={sysInfo} onRerankModels={onRerankModels} />);
  expect(words(view)).toContain("Groq, 412 left, estimated, can only talk");
  expect(onRerankModels).not.toHaveBeenCalled();
  await press(view, "Rank them again");
  expect(onRerankModels).toHaveBeenCalledOnce();
  await act(async () => view.unmount());
});

it("goes back to the best model when the service picked can't serve the one in use", async () => {
  const onSave = vi.fn(async () => true);
  const sysInfo = {
    has_groq_key: true,
    has_gemini_key: true,
    provider_mode: "gemini",
    model_override: "gemini-3.5-flash",
    reachable_models: [
      { provider: "gemini", models: ["gemini-3.5-flash"] },
      { provider: "groq", models: ["m1"] },
    ],
  };
  const view = await show(<ModelsPage open sysInfo={sysInfo} onSave={onSave} go={vi.fn()} />);
  await press(view, "I think with");
  await press(
    view,
    // The row with the same name is under it, in "Your keys".
    "All my keys",
  );
  expect(onSave).toHaveBeenLastCalledWith({ provider_mode: "auto" });
  await act(async () => view.unmount());
});

it("counts a model with several keys once, and says when it is back", () => {
  const now = new Date(2026, 11, 23, 18, 0).getTime();
  const benched = [
    { route: "groq\u001fm1\u001fa", secondsLeft: 600 },
    { route: "groq\u001fm1\u001fb", secondsLeft: 60 },
    { route: "gemini\u001fm2\u001fa", secondsLeft: 9 * 3600 },
  ];
  const all = restingModels({ benched }, now);
  expect(all.map((m) => [m.model, m.keys])).toEqual([
    ["m1", 2],
    ["m2", 1],
  ]);
  expect(all[0].until).toMatch(/^until \D*\d/);
  expect(all[1].until).toMatch(/^until tomorrow at /);
  expect(until(3 * 86400, now)).toBe("for 3 days");
  expect(keysLine({ has_groq_key: true, has_gemini_key: true }, all)).toBe(
    "Groq and Gemini, 2 models resting",
  );
  expect(keysLine({}, [])).toMatch(/^No key yet/);
  expect(leftNow({ remaining: { "groq\u001fm\u001fa": 3, "groq\u001fm\u001fb": 40 } })).toEqual({
    "groq::m": 40,
  });
  expect(leftNow({})).toEqual({});
});
