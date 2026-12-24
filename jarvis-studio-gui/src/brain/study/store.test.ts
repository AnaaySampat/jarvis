import { afterEach, beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  studyEveningAnswers: vi.fn(),
  studyEveningDone: vi.fn(async () => null),
  studyEveningSet: vi.fn(),
}));
vi.mock("../platform", async (real) => ({ ...(await real<object>()), ...phone }));

const kept = new Map<string, string>();
let full = false;
vi.stubGlobal("localStorage", {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (full && k === "jarvis.android.study.v1") throw new Error("quota");
    kept.set(k, String(v));
  },
  removeItem: (k: string) => void kept.delete(k),
});

const { getTodaySchedule, readAgenda, runSchedule } = await import("../schedule/store");
const { hasTimetable, ...study } = await import("./store");
const { answerTopic, syncEvening } = await import("./evening");
const { dispatch } = await import("../tools/dispatch");
type Week = import("./store").StudyWeek;

const lecture = (topic: string, start: string, end: string) => ({
  kind: "lecture" as const,
  topic,
  note: "",
  start,
  end,
});
/** Wednesday 4 to Friday 6 November 2026. */
const WEEK: Week = {
  batch: "Rankers",
  from: "2026-11-04",
  to: "2026-11-06",
  days: [
    {
      date: "2026-11-04",
      classes: [lecture("Vectors", "07:30", "10:30"), lecture("Optics", "11:00", "14:00")],
      off: "",
      doubts: [{ who: "Maths Doubts", start: "14:00", end: "16:00" }],
    },
    { date: "2026-11-05", classes: [], off: "Holiday", doubts: [] },
    {
      date: "2026-11-06",
      classes: [{ ...lecture("UT-4 MAIN Test", "09:00", "12:00"), kind: "test" }],
      off: "",
      doubts: [],
    },
  ],
};

beforeEach(() => {
  kept.clear();
  full = false;
  vi.clearAllMocks();
  phone.studyEveningAnswers.mockResolvedValue({ ok: true, answers: [] });
  phone.studyEveningSet.mockResolvedValue({ ok: true, notifications: true });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 4, 15, 0));
});
afterEach(() => vi.useRealTimers());

it("puts a week in the agenda beside the user's own rows, and takes only its own away", () => {
  runSchedule({ do: "add", day: "today", time: "18:00", task: "Call Nina" });
  expect(study.keepWeek(WEEK)).toEqual({ ok: true, added: 3, replaced: 0 });
  expect(getTodaySchedule().map((i) => `${i.time} ${i.task}`)).toEqual([
    "07:30 Vectors",
    "11:00 Optics",
    "18:00 Call Nina",
  ]);
  study.forgetTimetable();
  expect(hasTimetable()).toBe(false);
  expect(getTodaySchedule().map((i) => i.task)).toEqual(["Call Nina"]);
});

it("keeps nothing and says so when the phone's storage is full", () => {
  full = true;
  expect(study.keepWeek(WEEK).ok).toBe(false);
  expect(readAgenda()).toEqual({});
});

it("answers the class_timetable tool from the timetable, and changes nothing", async () => {
  const ask = (about: string, day = "today", who = "") =>
    dispatch({ type: "timetable", about, day, who }, {} as never);
  expect(await ask("day")).toMatchObject({ ok: false });
  study.keepWeek(WEEK);
  const mine = () => [...kept].filter(([k]) => k.startsWith("jarvis.android.")).join();
  const before = mine();
  expect((await ask("next_test")).summary).toBe(
    "Friday 6 November, in 2 days: UT-4 MAIN Test, 09:00 to 12:00.",
  );
  expect((await ask("day", "tomorrow")).summary).toBe("Thursday 5 November: no classes (Holiday).");
  expect((await ask("doubts", "today", "maths")).summary).toContain("Maths Doubts 14:00 to 16:00");
  expect(mine()).toBe(before);
});

it("suggests revision for what was shaky, and the evening asks about it once it is agreed", async () => {
  study.keepWeek(WEEK);
  const [first] = study.unanswered(study.loadStudy());
  expect(first?.topic).toBe("Vectors");
  answerTopic(first!, "lost");
  expect(phone.studyEveningDone).toHaveBeenCalledWith([first!.id]);
  const blocks = study.suggestRevision(study.loadStudy());
  // Today after class and tomorrow; Friday is the test.
  expect(blocks.map((b) => `${b.date} ${b.start} ${b.topic}`)).toEqual([
    "2026-11-04 16:00 Vectors",
    "2026-11-05 10:00 Vectors",
  ]);
  study.addRevision(blocks);
  expect(study.suggestRevision(study.loadStudy())).toEqual([]);
  await syncEvening();
  const [plan] = phone.studyEveningSet.mock.lastCall!;
  expect(plan).toMatchObject({ on: true, askAt: 1200 });
  expect(plan.days.map((d: { date: string }) => d.date)).toEqual(["2026-11-04", "2026-11-05"]);
});

it("acknowledges an answer from a notification only after it is saved", async () => {
  study.keepWeek(WEEK);
  const answer = {
    id: "2026-11-04|vectors",
    topic: "Vectors",
    date: "2026-11-04",
    answer: "shaky",
    at: 5,
  };
  phone.studyEveningAnswers.mockResolvedValueOnce({ ok: true, answers: [answer] });
  full = true;
  await syncEvening();
  expect(phone.studyEveningAnswers).toHaveBeenCalledTimes(1);
  full = false;
  phone.studyEveningAnswers.mockResolvedValueOnce({ ok: true, answers: [answer] });
  await syncEvening();
  expect(phone.studyEveningAnswers).toHaveBeenLastCalledWith([{ id: answer.id, at: 5 }]);
  expect(study.weakTopics(study.loadStudy()).map((t) => t.topic)).toEqual(["Vectors"]);
});

it("asks the phone nothing while there is no timetable", async () => {
  expect(await syncEvening()).toBeNull();
  expect(phone.studyEveningSet).not.toHaveBeenCalled();
});

it("offers the tool once there is a timetable, to a turn that asks about it", async () => {
  const { groupsFor, toolPalette, turnPalette } = await import("../tools/registry");
  const cfg = { tier: "gemini", keys: { gemini: ["k"] } } as never;
  const offered = (words: string) =>
    turnPalette(toolPalette(cfg, {}), groupsFor(words)).some((t) => t.name === "class_timetable");
  expect(offered("when's my next test?")).toBe(false);
  study.keepWeek(WEEK);
  for (const words of [
    "when's my next test?",
    "what lectures do I have tomorrow",
    "when can I ask maths doubts",
    "which topics am I weak in",
  ])
    expect(offered(words), words).toBe(true);
  expect(offered("turn on the flashlight")).toBe(false);
});

it("tells the phone to ask nothing more once the timetable is removed", async () => {
  study.keepWeek(WEEK);
  await syncEvening();
  expect(phone.studyEveningSet.mock.lastCall![0].days).not.toEqual([]);
  study.forgetTimetable();
  await syncEvening();
  expect(phone.studyEveningSet.mock.lastCall![0].days).toEqual([]);
});
