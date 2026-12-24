import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  studyEveningAnswers: vi.fn(async () => ({ ok: true, answers: [] })),
  studyEveningDone: vi.fn(async () => null),
  studyEveningSet: vi.fn(async () => ({ ok: true, notifications: true })),
}));
// Before the stores are imported: they pick their storage then.
const kept = vi.hoisted(() => {
  const map = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  });
  return map;
});
const study = vi.hoisted(() => ({ read: null, sheet: null }));
vi.mock("../../brain/platform", async (real) => ({ ...(await real()), ...phone }));
vi.mock("../../brain/study/pdfText", () => ({ pdfText: vi.fn(async () => study.read) }));
vi.mock("../../brain/study/store", async (real) => ({
  ...(await real()),
  readSheet: () => study.sheet,
}));
vi.mock("../../components/Sheet", () => import("../sheetForTests"));
import { getTodaySchedule, runSchedule } from "../../brain/schedule/store";
import { loadStudy } from "../../brain/study/store";
import { button, field, words } from "../readForTests";
import Timetable from "./Timetable";
import { timetableLine } from "./timetableWords";

/** A Wednesday, after class. */
const NOW = new Date(2026, 10, 4, 15, 0);
const lecture = (topic, start, end) => ({ kind: "lecture", topic, note: "", start, end });
const WEEK = {
  batch: "Rankers",
  from: "2026-11-04",
  to: "2026-11-06",
  days: [
    { date: "2026-11-04", classes: [lecture("Vectors", "07:30", "10:30")], off: "", doubts: [] },
    { date: "2026-11-05", classes: [], off: "Holiday", doubts: [] },
    {
      date: "2026-11-06",
      classes: [{ ...lecture("UT-4 MAIN Test", "09:00", "12:00"), kind: "test" }],
      off: "",
      doubts: [],
    },
  ],
};
const file = { name: "week.pdf", size: 1000, arrayBuffer: async () => new ArrayBuffer(8) };

let view;
const props = { open: true, onClose: vi.fn(), onUpload: vi.fn() };
const show = () =>
  act(async () => {
    view = create(<Timetable {...props} hud={{ feed: { now: NOW.getTime() } }} />);
  });
const press = (name) => act(async () => button(view, name).props.onClick());
const pick = () =>
  act(async () => field(view, "Timetable PDF").props.onChange({ target: { files: [file] } }));
const agenda = () => getTodaySchedule().map((i) => i.task);

beforeEach(() => {
  kept.clear();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  study.read = { ok: true, boxes: [] };
  study.sheet = { ok: true, week: WEEK, unsure: [] };
});
afterEach(() => vi.useRealTimers());

it("shows the week it read and puts nothing anywhere before the yes", async () => {
  study.sheet = { ...study.sheet, unsure: ["Thursday 5 November: no time beside “Optics”"] };
  await show();
  expect(words(view)).toContain("It isn’t sent anywhere");
  await pick();
  const said = words(view);
  for (const part of ["Is this right?", "Vectors", "until 10:30", "Holiday", "Test, until 12:00"])
    expect(said).toContain(part);
  expect(said).toContain("no time beside “Optics”");
  expect(agenda()).toEqual([]);
  await press("Put it in my days");
  expect(agenda()).toEqual(["Vectors"]);
  expect(words(view)).toContain("Your next test: UT-4 MAIN Test, on Friday");
  expect(phone.studyEveningSet).toHaveBeenCalled();
});

it("asks how a topic went, offers time for it, and adds only what stays ticked", async () => {
  await show();
  await pick();
  await press("Put it in my days");
  expect(timetableLine(NOW.getTime())).toBe("1 topic to tell me about");
  await press("Vectors");
  await press("Lost");
  expect(loadStudy().answers).toMatchObject([{ topic: "Vectors", answer: "lost" }]);
  expect(agenda()).toEqual(["Vectors"]);
  const boxes = view.root.findAll((n) => n.type === "button" && n.props.role === "checkbox");
  expect(boxes).toHaveLength(2);
  await act(async () => boxes[1].props.onClick());
  await press("Put it in my days");
  expect(agenda()).toEqual(["Vectors", "Revise Vectors"]);
  expect(runSchedule({ do: "get", day: "tomorrow" }).summary).not.toContain("Revise");
});

it("says why it can't read a PDF, and asks the chat only when told to", async () => {
  study.sheet = { ok: false, problem: "layout", unsure: [] };
  await show();
  await pick();
  expect(words(view)).toContain("couldn’t find a timetable");
  expect(words(view)).toContain("sends the file to Google’s Gemini");
  expect(props.onUpload).not.toHaveBeenCalled();
  await press("Ask about it in chat");
  expect(props.onUpload).toHaveBeenCalledWith(file);
});

it("takes the timetable out of the days again, and keeps what the user added", async () => {
  runSchedule({ do: "add", day: "today", time: "18:00", task: "Call Nina" });
  await show();
  await pick();
  await press("Put it in my days");
  expect(agenda()).toEqual(["Vectors", "Call Nina"]);
  await press("Remove the timetable");
  await press("Remove it");
  expect(agenda()).toEqual(["Call Nina"]);
  expect(phone.studyEveningSet.mock.lastCall[0].days).toEqual([]);
});

it("says so when the question can't show", async () => {
  phone.studyEveningSet.mockResolvedValue({ ok: true, notifications: false });
  await show();
  await pick();
  await press("Put it in my days");
  expect(words(view)).toContain("notifications are off");
  await press("Ask me how each topic went");
  expect(phone.studyEveningSet.mock.lastCall[0].on).toBe(false);
});
