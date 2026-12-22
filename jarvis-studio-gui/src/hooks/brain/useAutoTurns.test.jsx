import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const r = vi.hoisted(() => ({
  dueRoutines: vi.fn(() => [{ name: "gym", prompt: "b" }]),
  markRoutineRan: vi.fn(() => "2026-12-09"),
  unmarkRoutineRan: vi.fn(() => true),
  routineTurn: vi.fn((x) => `Run the routine ${x.name}`),
  syncRoutineAlarms: vi.fn(),
  syncPlanRuns: vi.fn(async () => 0),
  tappedRoutine: vi.fn(),
}));
vi.mock("../../brain/schedule/routines", () => r);
vi.mock("../../brain/schedule/intents", () => ({
  syncIntentFires: vi.fn(async () => {}),
  syncStandingIntents: vi.fn(),
}));
vi.mock("../../brain/platform", () => ({
  pollRoutineTap: vi.fn(async () => null),
  pollShare: vi.fn(async () => null),
}));
vi.mock("../../brain/tools/httpClient", () => ({ isOffline: () => false, inTauri: () => true }));
const plan = vi.hoisted(() => ({ handedOver: Promise.resolve() }));
vi.mock("../../brain/operator/modelPlan", () => ({ planHandedOver: () => plan.handedOver }));
vi.mock("../../brain/remote/tv", () => ({ linkUrl: vi.fn(), parseLink: vi.fn() }));
vi.mock("./storage", () => ({ SHARE_KEY: "k", kv: { get: vi.fn(), set: vi.fn() } }));
const c = vi.hoisted(() => ({
  noteShared: vi.fn(),
  urlsIn: vi.fn(() => []),
  castPlan: vi.fn(() => ({ ok: false })),
}));
vi.mock("../../brain/remote/cast", () => c);

const { useAutoTurns } = await import("./useAutoTurns");
const platform = await import("../../brain/platform");

let view;
const events = () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() });
beforeEach(() => {
  vi.stubGlobal("document", { visibilityState: "visible", ...events() });
  vi.stubGlobal("window", events());
});
afterEach(async () => {
  await act(async () => view?.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function runOnce(result) {
  const sendMessage = vi.fn(async () => result);
  function Harness() {
    useAutoTurns({
      secretsReady: true,
      busyRef: { current: false },
      listeningRef: { current: false },
      brainRef: { current: {} },
      sendMessage,
      pushWarning: vi.fn(),
      tvSetUp: false,
    });
    return null;
  }
  await act(async () => {
    view = create(<Harness />);
  });
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
  await act(async () => {});
  return sendMessage;
}

it("hands a run back that wasn't taken or ended in an error (it's due again)", async () => {
  const send = await runOnce(false);
  expect(send).toHaveBeenCalledWith("Run the routine gym", "Run gym", undefined, false, {
    routine: "gym",
  });
  expect(r.markRoutineRan).toHaveBeenCalledWith("gym", expect.any(Date), undefined);
  expect(r.unmarkRoutineRan).toHaveBeenCalledWith("gym", "2026-12-09");
  await act(async () => view.unmount());
  view = null;
  vi.clearAllMocks();
  await runOnce("error");
  expect(r.unmarkRoutineRan).toHaveBeenCalledWith("gym", "2026-12-09");
});

it("a routine waits for what the phone's own calls found, so it doesn't ask a spent model", async () => {
  // Lab run 14: the tapped routine asked the model its briefing had used up for the day,
  // a second before that news reached the page.
  let arrive;
  plan.handedOver = new Promise((done) => (arrive = done));
  const run = runOnce(true);
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(r.markRoutineRan).not.toHaveBeenCalled();
  arrive();
  expect(await run).toHaveBeenCalledTimes(1);
});

it("counts a tapped notice's run for the notice's day, and one that already ran not at all", async () => {
  r.tappedRoutine.mockReturnValueOnce({ name: "lock up", prompt: "x" });
  platform.pollRoutineTap.mockResolvedValueOnce({ seq: 1, name: "lock up", date: "2026-12-09" });
  await runOnce(true);
  expect(r.markRoutineRan).toHaveBeenCalledWith("lock up", expect.any(Date), "2026-12-09");
  await act(async () => view.unmount());
  view = null;
  vi.clearAllMocks();
  // Already ran: what is due runs instead, and not as the notice's.
  platform.pollRoutineTap.mockResolvedValueOnce({ seq: 1, name: "lock up", date: "2026-12-09" });
  await runOnce(true);
  expect(r.markRoutineRan).toHaveBeenCalledWith("gym", expect.any(Date), undefined);
});

it("keeps the run counted when it was answered, or when the user stopped it", async () => {
  await runOnce(true);
  expect(r.unmarkRoutineRan).not.toHaveBeenCalled();
  await act(async () => view.unmount());
  view = null;
  await runOnce(null);
  expect(r.unmarkRoutineRan).not.toHaveBeenCalled();
});

it("keeps a share for 'this', and sends a video link only the Cast device can play there", async () => {
  r.dueRoutines.mockReturnValue([]);
  platform.pollShare.mockResolvedValueOnce({ seq: 1, boot: "b", text: "look https://x.io/a.mp4" });
  c.urlsIn.mockReturnValueOnce(["https://x.io/a.mp4"]);
  c.castPlan.mockReturnValueOnce({ ok: true });
  const sendMessage = vi.fn(async () => true);
  function Harness() {
    useAutoTurns({
      secretsReady: true,
      busyRef: { current: false },
      listeningRef: { current: false },
      brainRef: { current: {} },
      sendMessage,
      pushWarning: vi.fn(),
      tvSetUp: false,
      castSetUp: true,
    });
    return null;
  }
  await act(async () => {
    view = create(<Harness />);
  });
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
  expect(c.noteShared).toHaveBeenCalledWith("look https://x.io/a.mp4");
  expect(sendMessage).toHaveBeenCalledWith(
    "Play this on the TV: https://x.io/a.mp4",
    "📺 https://x.io/a.mp4",
    undefined,
    false,
    { action: { type: "tv_control", do: "cast", target: "https://x.io/a.mp4" } },
  );
  r.dueRoutines.mockReturnValue([{ name: "gym", prompt: "b" }]);
});
