/* What the phone needs to work with JARVIS closed (the model plan, and the place a briefing
 * takes its weather for) has to be there before JARVIS is left: swiping it away kills the
 * page before anything can be handed over. */
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ brief: false, synced: [], place: "home" }));
vi.mock("../../brain/schedule/routines", () => ({
  BRIEFING_SAVED: "jarvis-briefing-saved",
  syncRoutineAlarms: vi.fn(),
  wantsBriefing: () => env.brief,
}));
vi.mock("../../brain/operator/modelPlan", () => ({
  KEEP_PLACE: "keep",
  briefingPlace: vi.fn(async (_cfg, wanted) => (wanted ? await env.place : "")),
  syncModelPlan: vi.fn(async (cfg, place) => {
    env.synced.push([cfg.key, place]);
    return { usable: 1 };
  }),
}));
vi.mock("../../brain/memory/overnight", () => ({
  armOvernight: vi.fn(),
  collectOvernight: vi.fn(async () => ({ native: true, armed: "", result: null })),
  overnightNight: () => null,
}));
vi.mock("../../brain/memory/digest", () => ({ digestDue: () => false, runDigest: vi.fn() }));
vi.mock("../../brain/lessonsNight", () => ({ exchangeLessons: vi.fn(async () => {}) }));
vi.mock("../../brain/ask", () => ({ benchFromNative: vi.fn() }));
vi.mock("../../brain/tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("./storage", () => ({
  MEMORY_SYNC_KEY: "k",
  kv: { get: vi.fn(), set: vi.fn() },
  toBrainConfig: (stored) => stored,
}));

const { useMemorySync } = await import("./useMemorySync");

let view;
let saved;
const storedRef = { current: {} };
function App({ stored, secretsReady }) {
  storedRef.current = stored;
  useMemorySync({
    memoryRef: { current: {} },
    pcRef: { current: null },
    memorySyncExchangeRef: { current: {} },
    syncMemoryRef: { current: null },
    memorySyncedRef: { current: null },
    stored,
    storedRef,
    secretsReady,
    busyRef: { current: false },
    listeningRef: { current: false },
    pushWarning: vi.fn(),
    removeChatActivity: vi.fn(),
    refreshConversations: vi.fn(),
  });
  return null;
}
const show = (props) =>
  act(async () => {
    if (view) view.update(<App {...props} />);
    else view = create(<App {...props} />);
  });

beforeEach(() => {
  env.brief = false;
  env.place = "home";
  env.synced.length = 0;
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("addEventListener", (name, fn) => name === "jarvis-briefing-saved" && (saved = fn));
  vi.stubGlobal("removeEventListener", vi.fn());
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

it("hands the phone its model plan while JARVIS is open, and again when a key changes", async () => {
  const none = { key: "" };
  await show({ stored: none, secretsReady: false });
  expect(env.synced).toEqual([]); // the keys aren't read yet: an empty plan would wipe the good one
  const first = { key: "one" };
  await show({ stored: first, secretsReady: true });
  expect(env.synced).toEqual([["one", ""]]);
  await show({ stored: first, secretsReady: true });
  expect(env.synced).toHaveLength(1);
  await show({ stored: { key: "two" }, secretsReady: true });
  expect(env.synced.at(-1)).toEqual(["two", ""]);
});

it("doesn't hold the plan, or the waits native calls hit, behind a slow place lookup", async () => {
  // Lab run 12: a briefing had spent a model's day, and the routine that ran as JARVIS
  // opened asked that model again while the place was still being looked up.
  let found;
  env.brief = true;
  env.place = new Promise((done) => (found = done));
  await show({ stored: { key: "one" }, secretsReady: true });
  expect(env.synced).toEqual([["one", "keep"]]);
  await act(async () => found("home"));
  expect(env.synced).toEqual([
    ["one", "keep"],
    ["one", "home"],
  ]);
});

it("hands over the place as soon as a briefing is saved", async () => {
  await show({ stored: { key: "one" }, secretsReady: true });
  env.brief = true;
  await act(async () => saved());
  expect(env.synced.at(-1)).toEqual(["one", "home"]);
});
