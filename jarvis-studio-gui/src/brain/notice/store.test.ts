import { beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  noticeSync: vi.fn(),
  noticeTake: vi.fn(),
  noticeHeard: vi.fn(),
  noticeConfig: vi.fn(),
}));
// Before the stores are imported: they pick their storage then.
const kept = vi.hoisted(() => {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  });
  return map;
});
vi.mock("../platform", async (real) => ({ ...(await real<object>()), ...phone }));
import { readAgenda } from "../schedule/store";
import type { PhoneNotice } from "../platform";
import {
  closeNotice,
  noticeFacts,
  noticeStatus,
  onNotices,
  planNotice,
  syncNotices,
} from "./store";

const AGENDA = "jarvis.android.schedule.v1";
/** Monday 2 November 2026, 12:00. */
const NOW = new Date(2026, 10, 2, 12, 0);
const answer = (yes: unknown[] = [], card: unknown[] = []) => ({
  ok: true,
  summary: "",
  yes,
  card,
  off: [],
  quieted: [],
  lead: 60,
  counts: [],
  notifications: true,
});
const block = {
  date: "2026-11-03",
  start: "17:00",
  end: "17:40",
  topic: "Thermodynamics",
  why: "Shaky, and the test is on Thursday",
};
const notice: PhoneNotice = {
  key: "revise:1",
  kind: "revise",
  parts: ["thermodynamics"],
  title: "Thermodynamics is still shaky",
  text: "",
  button: "Put it in my days",
  why: [],
  act: { do: "revise", blocks: [block] },
};
const yes = { id: "id-1", key: notice.key, title: notice.title, act: notice.act };
const rows = () => Object.values(readAgenda()).flat();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  kept.clear();
  for (const f of Object.values(phone)) f.mockReset().mockResolvedValue(answer());
});

it("puts a yes from a notification in the agenda before telling the phone it has it", async () => {
  phone.noticeTake.mockResolvedValueOnce(answer([yes])).mockImplementationOnce(async () => {
    expect(rows()).toHaveLength(1);
    return answer();
  });
  await syncNotices();
  expect(phone.noticeTake.mock.calls).toEqual([
    [[], []],
    [["id-1"], []],
  ]);
  expect(rows()[0]).toMatchObject({ date: "2026-11-03", time: "17:00" });
  // The phone hears of the block that was just put in.
  expect(Object.values(phone.noticeSync.mock.calls[0]![0].agenda).flat()).toHaveLength(1);
});

it("says so when the hour was taken meanwhile, and adds nothing", async () => {
  kept.set(
    AGENDA,
    JSON.stringify({
      tuesday: [{ time: "17:00", end: "18:00", task: "Dentist", date: "2026-11-03" }],
    }),
  );
  phone.noticeTake.mockResolvedValueOnce(answer([yes]));
  await syncNotices();
  expect(phone.noticeTake).toHaveBeenLastCalledWith([], ["id-1"]);
  expect(rows().map((r) => r.task)).toEqual(["Dentist"]);
});

it("the same press in the app is only a yes when it went in", async () => {
  expect(await planNotice(notice)).toBe("in");
  expect(phone.noticeHeard).toHaveBeenCalledWith(
    [{ key: "revise:1", kind: "revise", parts: ["thermodynamics"] }],
    "yes",
  );
  phone.noticeHeard.mockClear();
  // Its hour is the first block's now.
  const other = { ...block, topic: "Vectors" };
  const second = { ...notice, key: "revise:2", act: { do: "revise" as const, blocks: [other] } };
  expect(await planNotice(second)).toBe("taken");
  expect(phone.noticeHeard).not.toHaveBeenCalled();
  expect(rows()).toHaveLength(1);
});

it("hands over the coming days alone, and no evening question without a timetable", () => {
  kept.set(
    AGENDA,
    JSON.stringify({
      monday: [{ time: "15:00", task: "Near", date: "2026-11-02" }],
      friday: [{ time: "15:00", task: "Far", date: "2026-12-04" }],
    }),
  );
  const f = noticeFacts();
  expect(Object.values(f.agenda).flat()).toMatchObject([{ task: "Near" }]);
  expect(f.askAt).toBeNull();
});

const minutes = (date: string, h: number) => Date.parse(date + "T00:00Z") / 60_000 + h * 60;

it("doesn't put it over something on the calendar", async () => {
  const calendar = [
    { id: 1, title: "Dentist", start: minutes("2026-11-03", 17), end: minutes("2026-11-03", 18) },
  ];
  phone.noticeTake.mockResolvedValue({ ...answer(), calendar });
  expect(await planNotice(notice)).toBe("taken");
  expect(rows()).toEqual([]);
});

it("a yes of two hours with one gone isn't all done", async () => {
  const two = { ...block, date: "2026-11-04", topic: "Vectors" };
  const act = { do: "revise" as const, blocks: [block, two] };
  const calendar = [
    { id: 1, title: "Dentist", start: minutes("2026-11-03", 17), end: minutes("2026-11-03", 18) },
  ];
  phone.noticeTake.mockResolvedValueOnce({ ...answer([{ ...yes, act }]), calendar });
  await syncNotices();
  expect(phone.noticeTake).toHaveBeenLastCalledWith([], ["id-1"]);
  expect(rows()).toMatchObject([{ date: "2026-11-04" }]);
});

it("with no room left the phone keeps the yes, and the page doesn't say it's done", async () => {
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  phone.noticeTake.mockResolvedValue(answer([yes]));
  await syncNotices();
  expect(phone.noticeTake.mock.calls).toEqual([[[], []]]);
  await expect(planNotice(notice)).rejects.toThrow();
  expect(phone.noticeHeard).not.toHaveBeenCalled();
  full.mockRestore();
});

it("a button pressed while it syncs is taken in at once", async () => {
  phone.noticeSync.mockResolvedValueOnce(answer([yes]));
  phone.noticeTake.mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer([yes]));
  await syncNotices();
  expect(rows()).toHaveLength(1);
  expect(phone.noticeTake).toHaveBeenLastCalledWith(["id-1"], []);
});

it("keeps what the phone last said when it doesn't answer", async () => {
  const told = vi.fn();
  const off = onNotices(told);
  phone.noticeSync.mockResolvedValueOnce(answer([], [notice]));
  await syncNotices();
  expect(noticeStatus()?.card).toEqual([notice]);
  expect(told).toHaveBeenCalledTimes(1);
  phone.noticeHeard.mockResolvedValueOnce(null);
  expect(await closeNotice(notice, "no")).toBe(false);
  phone.noticeTake.mockRejectedValueOnce(new Error("gone"));
  await syncNotices();
  expect(noticeStatus()?.card).toEqual([notice]);
  off();
});
