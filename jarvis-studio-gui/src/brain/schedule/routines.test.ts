import { beforeEach, describe, expect, it, vi } from "vitest";

// The native scheduler (RoutineAlarms.kt): null = off-device, as in the browser.
const schedule = vi.hoisted(() => vi.fn(async (_list: unknown[]): Promise<unknown> => null));
const arrivals = vi.hoisted(() => vi.fn(async (_names: string[]): Promise<unknown> => null));
const planRuns = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock("../platform", () => ({
  scheduleRoutineAlarms: schedule,
  syncArrivals: arrivals,
  takePlanRuns: planRuns,
}));

import {
  BRIEFING_SAVED,
  addRoutine,
  claimRoutine,
  describeRoutines,
  dueRoutines,
  listRoutines,
  markRoutineRan,
  removeRoutine,
  homeRoutines,
  routineAlarms,
  routineWhen,
  routinePlan,
  routinesPromptHint,
  saveRoutine,
  syncPlanRuns,
  tappedRoutine,
  timedRoutineNote,
  wantsBriefing,
  unmarkRoutineRan,
} from "./routines";

// 2026-09-30 is a Wednesday.
const at = (h: number, m: number) => new Date(2026, 8, 30, h, m);

beforeEach(() => {
  for (const r of listRoutines()) removeRoutine(r.name);
});

describe("addRoutine", () => {
  it("normalises the time and defaults days to daily", () => {
    const r = addRoutine({ name: "Morning", prompt: "weather and news", time: "8:00" });
    expect(r.ok).toBe(true);
    expect(listRoutines()[0]).toMatchObject({ name: "Morning", time: "08:00", days: "daily" });
  });
  it("rejects bad input instead of saving it", () => {
    expect(addRoutine({ name: "", prompt: "x" }).ok).toBe(false);
    expect(addRoutine({ name: "a", prompt: "" }).ok).toBe(false);
    expect(addRoutine({ name: "a", prompt: "x", time: "after lunch" }).ok).toBe(false);
    expect(addRoutine({ name: "a", prompt: "x", time: "8am" }).ok).toBe(false);
    expect(listRoutines()).toHaveLength(0);
  });
  it("replaces a routine of the same name", () => {
    addRoutine({ name: "Gym", prompt: "one" });
    addRoutine({ name: "gym", prompt: "two", time: "07:00" });
    expect(listRoutines()).toHaveLength(1);
  });
});

describe("native routine alarms", () => {
  beforeEach(() => schedule.mockReset().mockResolvedValue(null));

  it("hands every save's timed routines to the native scheduler, days as getDay numbers", () => {
    addRoutine({ name: "macro", prompt: "x" });
    addRoutine({
      name: "brief",
      prompt: "y",
      time: "07:30",
      days: ["mon", "tue", "wed", "thu", "fri"],
    });
    expect(schedule).toHaveBeenLastCalledWith([
      { name: "brief", hour: 7, minute: 30, days: [1, 2, 3, 4, 5], lastRun: "", brief: false },
    ]);
    claimRoutine("brief", at(9, 0));
    expect(schedule.mock.lastCall?.[0]).toEqual([
      expect.objectContaining({ lastRun: "2026-09-30" }),
    ]);
    removeRoutine("brief");
    expect(schedule).toHaveBeenLastCalledWith([]);
  });
  it("maps day lists and skips untimed routines", () => {
    expect(
      routineAlarms([
        { name: "a", prompt: "x", time: "18:05", days: "sun,sat" },
        { name: "b", prompt: "x", days: "daily" },
      ]),
    ).toEqual([{ name: "a", hour: 18, minute: 5, days: [0, 6], lastRun: "", brief: false }]);
  });
  it("carries the form's briefing switch to the alarm, and asks for a place only then", () => {
    addRoutine({ name: "plain", prompt: "x", time: "07:00" });
    expect(wantsBriefing()).toBe(false);
    addRoutine({ name: "morning", prompt: "y", time: "07:30", brief: true });
    expect(schedule.mock.lastCall?.[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "plain", brief: false }),
        expect.objectContaining({ name: "morning", brief: true }),
      ]),
    );
    expect(wantsBriefing()).toBe(true);
    // A spoken edit doesn't know the switch and keeps it.
    addRoutine({ name: "morning", prompt: "z", time: "07:45" });
    expect(listRoutines().find((r) => r.name === "morning")?.brief).toBe(true);
    // Saving one says so at once, for the place it needs (useMemorySync).
    const said = vi.fn();
    vi.stubGlobal("dispatchEvent", said);
    addRoutine({ name: "plain", prompt: "x again", time: "08:00" });
    expect(said).not.toHaveBeenCalled();
    saveRoutine({ name: "morning", prompt: "y", time: "08:30", brief: true }, "morning");
    expect(said.mock.calls.map(([e]) => e.type)).toEqual([BRIEFING_SAVED]);
    vi.unstubAllGlobals();
    addRoutine({ name: "morning", prompt: "z", time: "07:45", brief: false });
    expect(wantsBriefing()).toBe(false);
  });
  it("hands the phone a plan only for a timed routine switched to run by itself whose words all compile", () => {
    addRoutine({
      name: "quiet",
      prompt: "turn on do not disturb and set volume to 20",
      time: "22:00",
    });
    expect(schedule.mock.lastCall?.[0]).toEqual([
      expect.not.objectContaining({ plan: expect.anything() }),
    ]);
    addRoutine({
      name: "quiet",
      prompt: "turn on do not disturb and set volume to 20",
      time: "22:00",
      background: true,
    });
    const alarm = (schedule.mock.lastCall?.[0] as { plan?: { steps: { kind: string }[] } }[])[0]!;
    expect(alarm.plan?.steps.map((s) => s.kind)).toEqual(["device", "volume"]);
    // A spoken edit keeps the switch; words that need the model leave it to a tap.
    addRoutine({ name: "quiet", prompt: "read me the news", time: "22:00" });
    expect(listRoutines()[0]?.background).toBe(true);
    expect(schedule.mock.lastCall?.[0]).toEqual([
      expect.not.objectContaining({ plan: expect.anything() }),
    ]);
    // While the phone runs it, the WebView never runs it again.
    addRoutine({
      name: "quiet",
      prompt: "turn on do not disturb",
      time: "08:00",
      background: true,
    });
    expect(dueRoutines(at(8, 5))).toEqual([]);
    // A routine that runs on asking (no time) never gets one.
    addRoutine({ name: "asked", prompt: "turn on do not disturb", background: true });
    expect(listRoutines().find((r) => r.name === "asked")?.background).toBeUndefined();
  });
  it("only promises a notification the phone said it can post", async () => {
    const r = addRoutine({ name: "check", prompt: "say the time", time: "19:21" }).routine!;
    expect(await timedRoutineNote(r)).toMatch(/can't schedule it on this device/);

    schedule.mockResolvedValue({
      ok: true,
      summary: "",
      exact: true,
      notifications: true,
      nextAt: 1,
    });
    addRoutine({ name: "check", prompt: "say the time", time: "19:21" });
    expect(await timedRoutineNote(r)).toBe(
      "At 19:21 I'll post a notification; tap it and I'll run the routine.",
    );

    schedule.mockResolvedValue({
      ok: true,
      summary: "",
      exact: false,
      notifications: true,
      nextAt: 1,
    });
    addRoutine({ name: "check", prompt: "say the time", time: "19:21" });
    expect(await timedRoutineNote(r)).toMatch(/may hold it a few minutes/);

    schedule.mockResolvedValue({
      ok: true,
      summary: "",
      exact: true,
      notifications: false,
      nextAt: 1,
    });
    addRoutine({ name: "check", prompt: "say the time", time: "19:21" });
    expect(await timedRoutineNote(r)).toMatch(/notifications are off/);
  });
  it("a tapped notification runs its routine once, and never one that's gone", () => {
    addRoutine({ name: "check", prompt: "say the time", time: "19:21" });
    expect(tappedRoutine("check", "2026-09-30")?.name).toBe("check");
    markRoutineRan("check", at(19, 22));
    expect(tappedRoutine("check", "2026-09-30")).toBeUndefined(); // same tap read again
    expect(tappedRoutine("check", "2026-09-29")).toBeUndefined(); // yesterday's, after today's run
    expect(tappedRoutine("check", "2026-10-01")?.name).toBe("check");
    expect(tappedRoutine("gone", "2026-09-30")).toBeUndefined();
  });
});

describe("saveRoutine (the on-screen form)", () => {
  it("renames in place, keeps today's run, and never overwrites another routine", () => {
    addRoutine({ name: "first", prompt: "a" });
    addRoutine({ name: "gym", prompt: "b", time: "07:00" });
    addRoutine({ name: "last", prompt: "c" });
    markRoutineRan("gym", at(7, 0));

    expect(saveRoutine({ name: "Last", prompt: "x" }, "gym").ok).toBe(false); // taken
    expect(saveRoutine({ name: "workout", prompt: "" }, "gym").ok).toBe(false); // invalid
    expect(listRoutines().map((r) => r.name)).toEqual(["first", "gym", "last"]);

    const r = saveRoutine(
      { name: "workout", prompt: "b2", time: "07:30", days: ["mon", "tue", "wed", "thu", "fri"] },
      "gym",
    );
    expect(r.ok).toBe(true);
    expect(listRoutines().map((x) => x.name)).toEqual(["first", "workout", "last"]);
    expect(listRoutines()[1]).toMatchObject({ prompt: "b2", time: "07:30", lastRun: "2026-09-30" });
    expect(dueRoutines(at(7, 45))).toHaveLength(0); // already ran today under its old name
  });
  it("adds a new one, and changing only a name's case is still an edit", () => {
    expect(saveRoutine({ name: "first", prompt: "a" }).ok).toBe(true);
    expect(saveRoutine({ name: "First", prompt: "x" }).ok).toBe(false);
    expect(saveRoutine({ name: "First", prompt: "x" }, "first").ok).toBe(true);
    expect(listRoutines()).toMatchObject([{ name: "First", prompt: "x" }]);
  });
});

describe("remove / claim", () => {
  it("refuses an ambiguous substring rather than guessing", () => {
    addRoutine({ name: "morning brief", prompt: "a" });
    addRoutine({ name: "morning gym", prompt: "b" });
    expect(removeRoutine("morning").ok).toBe(false);
    expect(listRoutines()).toHaveLength(2);
    expect(removeRoutine("morning gym").ok).toBe(true);
  });
  it("claim returns the steps and counts as today's run", () => {
    addRoutine({ name: "bedtime", prompt: "dnd on", time: "22:00" });
    const c = claimRoutine("bed", at(21, 0));
    expect(c.ok).toBe(true);
    expect(c.summary).toContain("dnd on");
    expect(dueRoutines(at(22, 5))).toHaveLength(0); // claimed today → not due again
  });
  it("describes an empty list", () => {
    expect(describeRoutines().summary).toMatch(/haven't saved/);
  });
});

describe("dueRoutines", () => {
  beforeEach(() => {
    addRoutine({
      name: "brief",
      prompt: "x",
      time: "08:00",
      days: ["mon", "tue", "wed", "thu", "fri"],
    });
  });
  it("is due from its time until the catch-up window closes", () => {
    expect(dueRoutines(at(7, 59))).toHaveLength(0);
    expect(dueRoutines(at(8, 0))).toHaveLength(1);
    expect(dueRoutines(at(9, 59))).toHaveLength(1);
    expect(dueRoutines(at(10, 0))).toHaveLength(0);
  });
  it("fires once a day and only on its days", () => {
    markRoutineRan("brief", at(8, 1));
    expect(dueRoutines(at(8, 30))).toHaveLength(0);
    expect(dueRoutines(new Date(2026, 9, 3, 8, 30))).toHaveLength(0); // Saturday
  });
  it("never fires an untimed routine", () => {
    addRoutine({ name: "macro", prompt: "y" });
    expect(dueRoutines(at(8, 30)).map((r) => r.name)).toEqual(["brief"]);
  });
});

describe("a late-night routine, across midnight", () => {
  // Saved on Tuesday, for 23:30. 2026-09-30 is a Wednesday, 1 October a Thursday.
  const night = (h: number, m: number) => new Date(2026, 9, 1, h, m);
  const late = (over: Partial<Parameters<typeof addRoutine>[0]> = {}) => {
    vi.setSystemTime(new Date(2026, 8, 29, 12, 0));
    expect(addRoutine({ name: "lock up", prompt: "x", time: "23:30", ...over }).ok).toBe(true);
  };
  const names = (now: Date) => dueRoutines(now).map((r) => r.name);
  const lastRun = () => listRoutines()[0]?.lastRun;
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  it("is still due after midnight until its window closes", () => {
    late();
    expect(names(at(23, 29))).toEqual([]);
    expect(names(at(23, 45))).toEqual(["lock up"]);
    expect(names(night(0, 20))).toEqual(["lock up"]);
    expect(names(night(1, 29))).toEqual(["lock up"]);
    expect(names(night(1, 30))).toEqual([]);
  });

  it("counts a run after midnight for the night it was due, so tonight's still comes", () => {
    late();
    markRoutineRan("lock up", night(0, 20));
    expect(lastRun()).toBe("2026-09-30");
    expect(names(night(0, 21))).toEqual([]); // not a second time
    expect(names(night(23, 30))).toEqual(["lock up"]); // and not skipped
    markRoutineRan("lock up", night(23, 31));
    expect(lastRun()).toBe("2026-10-01");
    expect(names(new Date(2026, 9, 2, 0, 20))).toEqual([]);
  });

  it("goes by the weekday it was due on, not the one it is now", () => {
    late({ days: ["wed"] });
    expect(names(night(0, 20))).toEqual(["lock up"]); // Thursday, for Wednesday
    late({ days: ["thu"] });
    expect(names(night(0, 20))).toEqual([]);
    expect(names(new Date(2026, 9, 2, 0, 20))).toEqual(["lock up"]); // Friday, for Thursday
  });

  it("doesn't run what ran, or was asked for, before midnight", () => {
    late();
    claimRoutine("lock up", at(21, 0));
    expect(names(at(23, 35))).toEqual([]);
    expect(names(night(0, 20))).toEqual([]);
    expect(names(night(23, 35))).toEqual(["lock up"]);
  });

  it("counts a missed night's run asked for by name as that night's", () => {
    late();
    claimRoutine("lock up", night(0, 20));
    expect(names(night(0, 21))).toEqual([]);
    expect(names(night(23, 35))).toEqual(["lock up"]);
  });

  it("isn't missed when it was only saved after midnight", () => {
    late();
    vi.setSystemTime(night(0, 10));
    addRoutine({ name: "lock up", prompt: "y", time: "23:30" });
    expect(names(night(0, 20))).toEqual([]);
    expect(names(night(23, 30))).toEqual(["lock up"]);
  });

  it("counts a notice tapped in the morning for the night it was posted", () => {
    late();
    const tap = () => tappedRoutine("lock up", "2026-09-30")?.name;
    expect(tap()).toBe("lock up");
    markRoutineRan("lock up", night(8, 0), "2026-09-30");
    expect(lastRun()).toBe("2026-09-30");
    expect(tap()).toBeUndefined(); // a WebView reload reads the same tap again
    expect(names(night(23, 30))).toEqual(["lock up"]);
    // Tapped once the same night's run is due again: it is that one.
    expect(tappedRoutine("lock up", "2026-10-01")?.name).toBe("lock up");
    markRoutineRan("lock up", new Date(2026, 9, 2, 23, 31), "2026-10-01");
    expect(lastRun()).toBe("2026-10-02");
  });

  it("hands a failed run back once, whichever side of midnight it failed on", () => {
    late();
    let mark = markRoutineRan("lock up", at(23, 59));
    expect(unmarkRoutineRan("lock up", mark, night(0, 1))).toBe(true); // failed after midnight
    expect(names(night(0, 2))).toEqual(["lock up"]);
    mark = markRoutineRan("lock up", night(0, 2));
    expect(unmarkRoutineRan("lock up", mark, night(0, 3))).toBe(false); // that night's one retry
    expect(names(night(0, 4))).toEqual([]);
    // Tonight's has its own.
    mark = markRoutineRan("lock up", night(23, 31));
    expect(unmarkRoutineRan("lock up", mark, night(23, 32))).toBe(true);
    expect(lastRun()).toBe("2026-09-30");
    expect(names(night(23, 33))).toEqual(["lock up"]);
  });
});

describe("starter routines", () => {
  // A fresh module = a fresh in-memory store, i.e. a first launch.
  const firstLaunch = async () => {
    vi.resetModules();
    return import("./routines");
  };

  it("seeds movie night and bedtime once, and a removed starter stays removed", async () => {
    const m = await firstLaunch();
    expect(m.listRoutines().map((r) => r.name)).toEqual(["movie night", "bedtime"]);
    expect(m.removeRoutine("bedtime").ok).toBe(true);
    expect(m.listRoutines().map((r) => r.name)).toEqual(["movie night"]);
  });
  it("never overwrites the user's own routine of the same name", async () => {
    const m = await firstLaunch();
    expect(m.addRoutine({ name: "Movie Night", prompt: "mine" }).ok).toBe(true);
    const mine = m.listRoutines().filter((r) => r.name.toLowerCase() === "movie night");
    expect(mine).toHaveLength(1);
    expect(mine[0].prompt).toBe("mine");
  });
  it("claiming a starter doesn't mutate the built-in definition", async () => {
    const m = await firstLaunch();
    m.claimRoutine("movie night", at(20, 0));
    expect(m.STARTER_ROUTINES[0].lastRun).toBeUndefined();
  });
});

describe("routinesPromptHint", () => {
  it("names the saved routines so saying one alone runs it", () => {
    addRoutine({ name: "date night", prompt: "x" });
    expect(routinesPromptHint()).toContain("“date night”");
    expect(routinesPromptHint()).toContain("manage_routine");
  });
  it("is empty with no routines", () => {
    expect(routinesPromptHint()).toBe("");
  });
});

describe("routineWhen", () => {
  it("says when each kind of routine runs", () => {
    expect(routineWhen({ days: "daily" })).toBe("When you ask");
    expect(routineWhen({ time: "08:00", days: "daily" })).toBe("Every day at 08:00");
    expect(routineWhen({ time: "07:30", days: "weekdays" })).toBe("Weekdays at 07:30");
    expect(routineWhen({ time: "10:00", days: "weekends" })).toBe("Weekends at 10:00");
    expect(routineWhen({ time: "18:30", days: "fri,mon,wed" })).toBe("Mon, Wed, Fri at 18:30");
  });
});

describe("when I get home", () => {
  it("a 'home' routine has no time, says so, and is handed to the arrival watcher", () => {
    const res = addRoutine({ name: "Welcome", prompt: "turn on the TV", at_home: true });
    expect(res.ok).toBe(true);
    expect(res.routine).toMatchObject({ trigger: "home", origin: "phone" });
    expect(res.routine!.time).toBeUndefined();
    expect(res.summary).toContain("when you get home");
    expect(routineWhen(res.routine!)).toBe("When you get home");
    expect(arrivals).toHaveBeenLastCalledWith([{ name: "Welcome", lastRun: "" }]);
    markRoutineRan("Welcome", at(18, 0));
    expect(arrivals).toHaveBeenLastCalledWith([{ name: "Welcome", lastRun: "2026-09-30" }]);
    expect(routineAlarms(listRoutines())).toEqual([]); // never on the clock
    expect(dueRoutines(at(23, 0))).toEqual([]);
  });

  it("the PC's home routines aren't watched here", () => {
    expect(
      homeRoutines([
        { name: "a", prompt: "x", days: "daily", trigger: "home" },
        { name: "b", prompt: "x", days: "daily", trigger: "home", origin: "pc" },
        { name: "c", prompt: "x", days: "daily", time: "08:00" },
      ]),
    ).toEqual([{ name: "a", lastRun: "" }]);
  });
});

describe("routines the phone runs by itself", () => {
  it("previews the same plan the alarm gets, and none when a step needs JARVIS", () => {
    expect(routinePlan("turn on the flashlight and call Mom")?.steps).toEqual([
      expect.objectContaining({ kind: "device", says: "turn the flashlight on" }),
      expect.objectContaining({ kind: "call", to: "Mom" }),
    ]);
    expect(routinePlan("turn on do not disturb and tell me the weather")).toBeNull();
    expect(routinePlan("set a timer for 5 minutes")).toBeNull();
  });
  it("counts a native run as that day's run, once, and ignores unknown names and bad dates", async () => {
    addRoutine({ name: "quiet", prompt: "turn on do not disturb", time: "08:00" });
    planRuns.mockResolvedValueOnce([
      { name: "quiet", date: "2026-09-30", ok: true, summary: "", at: 0 },
      { name: "gone", date: "2026-09-30", ok: true, summary: "", at: 0 },
      { name: "quiet", date: "yesterday", ok: true, summary: "", at: 0 },
    ]);
    expect(await syncPlanRuns()).toBe(1);
    expect(listRoutines()[0]?.lastRun).toBe("2026-09-30");
    expect(dueRoutines(at(8, 5))).toEqual([]);
    // An older run never moves lastRun back.
    planRuns.mockResolvedValueOnce([
      { name: "quiet", date: "2026-09-29", ok: true, summary: "", at: 0 },
    ]);
    expect(await syncPlanRuns()).toBe(0);
    expect(listRoutines()[0]?.lastRun).toBe("2026-09-30");
  });
});

describe("a routine run that failed", () => {
  it("is due again, once a day, and a later day's mark is left alone", () => {
    addRoutine({ name: "gym", prompt: "b", time: "07:00" });
    addRoutine({ name: "news", prompt: "c", time: "07:00" });
    const mark = markRoutineRan("gym", at(7, 1));
    expect(mark).toEqual({ day: "2026-09-30" });
    expect(dueRoutines(at(7, 2))).toHaveLength(1); // news only
    expect(unmarkRoutineRan("gym", mark, at(7, 2))).toBe(true);
    expect(listRoutines().find((r) => r.name === "gym")?.lastRun).toBeUndefined();
    expect(dueRoutines(at(7, 3)).map((r) => r.name)).toContain("gym");
    // Another routine's retry doesn't reset this one's.
    const newsMark = markRoutineRan("news", at(7, 3));
    expect(unmarkRoutineRan("news", newsMark, at(7, 3))).toBe(true);
    // Fails again the same day: stays marked.
    const again = markRoutineRan("gym", at(7, 4));
    expect(unmarkRoutineRan("gym", again, at(7, 5))).toBe(false);
    expect(dueRoutines(at(7, 6)).map((r) => r.name)).not.toContain("gym");
    // Nothing to hand back if the mark isn't that run's (another day's run), or it's gone.
    const old = { day: "2026-09-29" };
    expect(unmarkRoutineRan("gym", old, new Date(2026, 9, 1, 7, 5))).toBe(false);
    expect(markRoutineRan("nothing", at(7, 5))).toBeUndefined();
    expect(unmarkRoutineRan("nothing", undefined, at(7, 5))).toBe(false);
  });
});
