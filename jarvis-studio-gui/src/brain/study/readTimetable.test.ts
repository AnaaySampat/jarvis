import { beforeEach, expect, it, vi } from "vitest";

const pdf = vi.hoisted(() => ({ read: vi.fn(), sheet: vi.fn() }));
vi.mock("./pdfText", () => ({ pdfText: pdf.read }));
vi.mock("./store", () => ({ readSheet: pdf.sheet }));
import { handsOverTimetable } from "./readTimetable";

const file = (name = "week.pdf") => new File([new Uint8Array(4)], name);
beforeEach(() => {
  vi.clearAllMocks();
  pdf.read.mockResolvedValue({ ok: true, boxes: [] });
  pdf.sheet.mockReturnValue({ ok: true, week: { days: [] }, unsure: [] });
});

it("a timetable sent only to be kept is handed over", async () => {
  expect(await handsOverTimetable(file(), "This is my next week's schedule.")).toBe(true);
  expect(await handsOverTimetable(file(), "")).toBe(true);
});

it("a question about it, or another kind of file, goes to the chat unread", async () => {
  expect(await handsOverTimetable(file(), "When is my first class?")).toBe(false);
  expect(await handsOverTimetable(file("week.txt"), "This is my schedule")).toBe(false);
  expect(pdf.read).not.toHaveBeenCalled();
});

it("a PDF with no timetable I can read goes to the chat", async () => {
  pdf.sheet.mockReturnValue({ ok: false, problem: "layout", unsure: [] });
  expect(await handsOverTimetable(file(), "This is my schedule")).toBe(false);
  pdf.read.mockRejectedValue(new Error("broken"));
  expect(await handsOverTimetable(file(), "This is my schedule")).toBe(false);
});
