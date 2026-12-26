import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { directCommand } from "../brain/directCommands";
import {
  AHEAD_MS,
  WEATHER_OLD_MS,
  clip,
  clockTime,
  dayEvents,
  homeEvents,
  homeLines,
  homeNeeds,
  homeTask,
  laterReminders,
  shareLeft,
  untimedRows,
} from "./homeFeed";

// Wednesday 23 December 2026. Local time throughout, whatever zone the machine is in.
const at = (h, m = 0, day = 23, month = 11) => new Date(2026, month, day, h, m).getTime();
const NOW = at(17, 40);
const GB = "en-GB";

beforeAll(() => vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => vi.setSystemTime(NOW));
afterAll(() => vi.useRealTimers());

const row = (time, task, date = "2026-12-23") => ({ time, task, date });
const routine = (name, time, more = {}) => ({ name, prompt: "x", time, days: "daily", ...more });
const mission = (more = {}) => ({
  id: "ms-1",
  objective: "Check the timetable",
  success: "",
  time: "20:15",
  days: [0, 1, 2, 3, 4, 5, 6],
  sources: [{ kind: "calendar" }],
  until: "2026-12-31",
  callsPerTick: 1,
  created: at(9, 0, 20),
  state: "active",
  lastRun: "",
  log: [],
  ...more,
});
const list = (sources, now = NOW) =>
  homeEvents(sources, now, GB).map((e) => `${e.time} ${e.label}`);

describe("the next twelve hours", () => {
  it("puts every source on one ring, soonest first", () => {
    const events = homeEvents(
      {
        agenda: { wednesday: [row("18:00", "Call Nina")] },
        routines: [routine("bedtime", "22:30")],
        missions: [mission()],
        reminders: [{ id: "r", text: "Take the bins out", at: at(6, 0, 24) - 3_600_000 }],
        timers: [
          { id: "t", label: "Step 2: Boil", deadline: at(17, 50), state: "running" },
          { id: "u", label: "Over", deadline: at(17, 55), state: "cancelled" },
        ],
      },
      NOW,
      GB,
    );
    expect(events.map((e) => [e.time, e.label, e.source])).toEqual([
      ["17:50", "Step 2: Boil", "timer"],
      ["18:00", "Call Nina", "agenda"],
      ["20:15", "Check the timetable", "mission"],
      ["22:30", "bedtime", "routine"],
      ["5:00", "Take the bins out", "reminder"],
    ]);
    expect(events[1].at).toBe(at(18));
  });

  it("leaves out what has passed, what is due this very minute, and what is further off", () => {
    const agenda = {
      wednesday: [row("09:00", "Past"), row("17:40", "Now"), row("17:41", "Next")],
      thursday: [row("05:40", "Edge", "2026-12-24"), row("05:41", "Beyond", "2026-12-24")],
    };
    expect(list({ agenda })).toEqual(["17:41 Next", "5:40 Edge"]);
  });

  it("leaves out rows with no time on a clock", () => {
    const agenda = { wednesday: [row("", "Milk"), row("after lunch", "Walk"), row("6pm", "Old")] };
    expect(list({ agenda })).toEqual(["18:00 Old"]);
  });

  it("puts nothing on the ring for a time no clock has", () => {
    // Date would have rolled it over to 01:00 tomorrow.
    const agenda = { wednesday: [row("25:00", "Odd"), row("23:75", "Odder")] };
    expect(list({ agenda })).toEqual([]);
  });

  it("goes by the date a row is for, not only by its weekday", () => {
    // Filed under Wednesday, for the next one.
    expect(list({ agenda: { wednesday: [row("18:00", "Dentist", "2026-12-30")] } })).toEqual([]);
    // From before rows had dates: its next weekday.
    expect(list({ agenda: { wednesday: [{ time: "18:00", task: "Gym" }] } })).toEqual([
      "18:00 Gym",
    ]);
  });

  it("goes past midnight", () => {
    const now = at(23, 50);
    vi.setSystemTime(now);
    const sources = {
      agenda: { thursday: [row("07:30", "Train", "2026-12-24")] },
      routines: [routine("late", "00:10"), routine("bedtime", "22:30")],
    };
    expect(list(sources, now)).toEqual(["0:10 late", "7:30 Train"]);
  });

  it("asks the core which days a routine is due", () => {
    const routines = [
      routine("ran today", "19:00", { lastRun: "2026-12-23" }),
      routine("ran yesterday", "19:05", { lastRun: "2026-12-22" }),
      routine("weekends only", "19:10", { days: "weekends" }),
      routine("mid week", "19:15", { days: "wed,fri" }),
      routine("the PC's", "19:20", { origin: "pc" }),
      routine("when asked", undefined),
      routine("on getting home", undefined, { trigger: "home" }),
      // Its Thursday run is past midnight, and today's run doesn't stand for it.
      routine("night", "00:30", { lastRun: "2026-12-23" }),
    ];
    expect(list({ routines })).toEqual(["19:05 ran yesterday", "19:15 mid week", "0:30 night"]);
  });

  it("asks the core which days a mission checks", () => {
    const quiet = [
      mission({ state: "stopped" }),
      mission({ lastRun: "2026-12-23" }),
      mission({ days: [0] }),
      mission({ until: "2026-12-22" }),
      { time: "20:15", objective: 4 },
    ];
    expect(list({ missions: quiet })).toEqual([]);
    expect(list({ missions: [mission()] })).toEqual(["20:15 Check the timetable"]);
  });

  it("shows a thing kept in two places once", () => {
    const sources = {
      // A later-day reminder is on the agenda too, with JARVIS's own prefix.
      reminders: [{ id: "r", text: "Call  Nina", at: at(18) }],
      agenda: { wednesday: [row("18:00", "Reminder: call Nina"), row("18:00", "Dentist")] },
    };
    const events = homeEvents(sources, NOW, GB);
    expect(events.map((e) => [e.label, e.source])).toEqual([
      ["Call Nina", "reminder"],
      ["Dentist", "agenda"],
    ]);
  });

  it("keeps the wall-clock time when the clocks change", () => {
    // In whichever zone this runs: every day of the year, 02:30 the next morning.
    for (let d = 0; d < 365; d++) {
      const eve = new Date(2026, 0, 1 + d, 20, 0);
      vi.setSystemTime(eve);
      const [e] = homeEvents({ routines: [routine("early", "02:30")] }, eve.getTime(), GB);
      expect(e.at).toBe(new Date(2026, 0, 2 + d, 2, 30).getTime());
      expect(e.at - eve.getTime()).toBeLessThanOrEqual(AHEAD_MS);
    }
  });

  it("writes the time the phone's way, without AM or PM on the ring", () => {
    expect(clockTime(at(18), GB)).toBe("18:00");
    expect(clockTime(at(18), "en-US")).toBe("6:00");
    expect(clockTime(at(18), "ko-KR")).toBe("6:00");
    expect(clockTime(at(18), "en-US", true)).toMatch(/^6:00\sPM$/);
  });
});

describe("the sentences", () => {
  const weather = { temp: 12.4, condition: "overcast", code: 3, location: "Mumbai, Maharashtra" };
  const say = (more = {}, now = NOW) =>
    homeLines({ now, weather, sources: {}, locale: GB, ...more });
  const next = (task) => say({ sources: { agenda: { wednesday: [row("18:00", task)] } } })[2];

  it("greets, gives the weather and the next thing", () => {
    expect(say({ sources: { agenda: { wednesday: [row("18:00", "Call Nina")] } } })).toEqual([
      "Good evening.",
      "It's 12° and overcast in Mumbai.",
      "Next at 18:00: Call Nina.",
    ]);
  });

  it("asks what it can do when it has nothing to say", () => {
    expect(say({ weather: null })).toEqual(["Good evening.", "What can I do for you?"]);
    expect(say()).toHaveLength(2);
  });

  it("never bends the user's words", () => {
    expect(next("I need to call Nina about Sunday.")).toBe(
      "Next at 18:00: I need to call Nina about Sunday.",
    );
    expect(next("Did you take your pills?")).toBe("Next at 18:00: Did you take your pills?");
    expect(next("दवाई लेना")).toBe("Next at 18:00: दवाई लेना.");
    expect(next("歯医者に行く。")).toBe("Next at 18:00: 歯医者に行く。");
    expect(next("Party 🎉")).toBe("Next at 18:00: Party 🎉");
    expect(next("  gym\n legs ")).toBe("Next at 18:00: gym legs.");
    // Right-to-left words stay on their own side of the time and the full stop.
    expect(next("موعد الطبيب")).toBe("Next at 18:00: \u2068موعد الطبيب\u2069.");
  });

  it("cuts a long task at a word, never inside an emoji", () => {
    const line = next(
      "Pick up the parcel from the post office before it closes and bring the blue card",
    );
    expect(line).toBe("Next at 18:00: Pick up the parcel from the post office…");
    expect(line.length).toBeLessThanOrEqual(60);
    expect(clip("👩‍👩‍👧‍👦👩‍👩‍👧‍👦👩‍👩‍👧‍👦", 2)).toBe("👩‍👩‍👧‍👦…");
  });

  it("knows the rest of today beyond the ring, and says which half of the day", () => {
    const now = at(8);
    vi.setSystemTime(now);
    const sources = { agenda: { wednesday: [row("21:00", "Cinema")] } };
    expect(homeEvents(sources, now, GB)).toEqual([]);
    expect(homeLines({ now, sources, locale: "en-US" })[1]).toMatch(/^Next at 9:00\sPM: Cinema\.$/);
  });

  it("falls back on today's list when nothing has a time", () => {
    const agenda = { wednesday: [row("", "Buy milk"), row("", "Post"), row("08:00", "Run")] };
    expect(say({ weather: null, sources: { agenda } })[1]).toBe(
      "On your list today: Buy milk, and 1 more.",
    );
    const other = { friday: [row("", "Gym")], wednesday: [row("", "Later", "2026-12-30")] };
    expect(say({ weather: null, sources: { agenda: other } })[1]).toBe("What can I do for you?");
  });

  it("keeps a time that is only words, on its day", () => {
    const gym = row("after lunch", "Gym", "2026-12-25");
    const sources = { agenda: { friday: [gym, row("25:00", "Call", "2026-12-25")] } };
    expect(say({ weather: null, sources })[1]).toBe("What can I do for you?");
    const friday = at(9, 0, 25);
    vi.setSystemTime(friday);
    expect(say({ weather: null, sources }, friday)[1]).toBe(
      "On your list today: Gym, after lunch, and 1 more.",
    );
    const odd = { agenda: { friday: [row("25:00", "Call", "2026-12-25")] } };
    expect(say({ weather: null, sources: odd }, friday)[1]).toBe(
      "On your list today: Call, 25:00.",
    );
  });

  it("doesn't pass old weather off as now, or let a long place name fill the screen", () => {
    expect(say({ weatherAge: WEATHER_OLD_MS + 1 })[1]).toBe("What can I do for you?");
    const long = {
      ...weather,
      location: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch",
    };
    expect(say({ weather: long })[1]).toBe("It's 12° and overcast.");
  });

  it("says what is missing and what still works, instead of the weather", () => {
    expect(say({ problem: "offline" })).toEqual([
      "Good evening.",
      "I'm offline, but I can do phone commands and tell the time.",
    ]);
    expect(say({ problem: "nokey" })[1]).toBe(
      "I need an AI key, except for phone commands and the time.",
    );
    // What that rests on: these are recognised without a model (requests/turn.ts).
    for (const [words, name] of [
      ["What time is it?", "get_time"],
      ["turn on the flashlight", "device_control"],
    ])
      expect(directCommand(words)?.name).toBe(name);
    const sources = { agenda: { wednesday: [row("18:00", "Call Nina")] } };
    expect(say({ problem: "offline", sources })[2]).toBe("Next at 18:00: Call Nina.");
  });

  it("never has more than three lines, each short enough to read large", () => {
    for (const problem of [undefined, "nokey", "offline"])
      for (const task of ["", "a ".repeat(200), "x".repeat(200)]) {
        const lines = say({ problem, sources: { agenda: { wednesday: [row("18:00", task)] } } });
        expect(lines.length).toBeLessThanOrEqual(3);
        for (const l of lines) expect(l.length).toBeLessThanOrEqual(61);
      }
  });
});

describe("what waits for the user", () => {
  const d = (id, mins, more = {}) => ({
    id,
    kind: "message",
    title: `Send to ${id}?`,
    expiresAt: NOW + mins * 60_000,
    createdAt: NOW + (mins - 120) * 60_000,
    ...more,
  });
  const fix = {
    label: "PC",
    value: "Pairing rejected",
    need: "Pair",
    why: "Again",
    onClick: vi.fn(),
  };

  it("lists the soonest to run out first and setup after it", () => {
    const onOpenWaiting = vi.fn();
    const needs = homeNeeds({
      rows: [d("Ann", 90), d("Bo", 30, { kind: "question", title: "Which Bo?" }), d("Gone", 0)],
      toFix: [fix],
      now: NOW,
      onOpenWaiting,
    });
    expect(needs.map(({ kind, title, detail, left }) => [kind, title, detail, left])).toEqual([
      ["waiting", "Which Bo?", "Pick one, 30 min left", 0.25],
      ["waiting", "Send to Ann?", "Waiting for your OK, 1 h 30 min left", 0.75],
      ["setup", "Pair", "Again", null],
    ]);
    // Each opens as itself, not as the list.
    needs[1].open();
    expect(onOpenWaiting).toHaveBeenLastCalledWith("Ann");
    needs[0].open();
    expect(onOpenWaiting).toHaveBeenLastCalledWith("Bo");
    needs[2].open();
    expect(fix.onClick).toHaveBeenCalledOnce();
  });

  it("puts what was noticed between what waits and the setup, and says once what stopped", () => {
    const onSeen = vi.fn();
    const onOpenNotices = vi.fn();
    const card = [{ key: "alarm:1", title: "No alarm", text: "Vectors is at 7:30." }];
    const read = (more) =>
      homeNeeds({
        rows: [d("Ann", 90)],
        toFix: [fix],
        now: NOW,
        onOpenNotices,
        onSeen,
        notices: { card, quieted: [] },
        ...more,
      });
    const needs = read();
    expect(needs.map((n) => n.kind)).toEqual(["waiting", "notice", "setup"]);
    expect(needs[1]).toMatchObject({ title: "No alarm", detail: "Vectors is at 7:30." });
    needs[1].seen();
    expect(onSeen).toHaveBeenCalledWith(card[0]);
    needs[1].open();
    expect(onOpenNotices).toHaveBeenCalledOnce();
    expect(read({ onSeen: undefined })[1].seen).toBeUndefined();
    expect(read({ notices: { card: [], quieted: ["overlap"] } })[1].title).toBe(
      "I stopped telling you about something",
    );
    expect(read({ notices: null }).map((n) => n.kind)).toEqual(["waiting", "setup"]);
  });

  it("gives no share when the phone didn't say when it began", () => {
    expect(shareLeft({ expiresAt: NOW + 1000 }, NOW)).toBeNull();
    expect(shareLeft({ createdAt: NOW, expiresAt: NOW + 10 }, NOW + 99)).toBe(0);
  });
});

describe("the running task", () => {
  const step = (code, line, ok = true) => ({ kind: "step", step: code, line, ok });
  const phone = (items, more = {}) => ({
    kind: "phone",
    goal: "Add an alarm",
    status: "executing",
    items,
    ...more,
  });
  const ms = " [obs:120ms llm:900ms exec:80ms total:1100ms]";

  it("says the operator's moves in plain words, and only its moves", () => {
    const task = homeTask(
      phone([
        step("plan", "plan: 1. Open Clock → 2. Add"),
        step("info", "(diagnostics) llm call 900ms"),
        step("open_app", `open_app Clock — ok${ms}`),
        { kind: "shot", image: "x" },
        step("look", "looked at phone screenshot"),
        step("tap", `tap[3] "Add alarm" — ok (re-observed)${ms}`),
        step("scroll", `scroll down — ok${ms}`),
        step(
          "tap",
          `tap[9] — failed: The control is gone — look again [code:stale obs:1ms]`,
          false,
        ),
        step("set_text", `set_text[5] "Alarm name" ← "swim bag" — ok${ms}`),
        step("tap_point", `tap_point "Save" (500,900) — ok${ms}`),
        step("info", "  → Save went away"),
        // The journal's own receipts, which reach the row beside the feed.
        { kind: "step", line: "tap:ok", ok: true, receiptKey: "native:7:tap:ok" },
      ]),
    );
    expect(task).toEqual({
      goal: "Add an alarm",
      app: "Clock",
      steps: [
        { text: "Open Clock", state: "done" },
        { text: "Tap “Add alarm”", state: "done" },
        { text: "Scroll down", state: "done" },
        { text: "Tap something with no name", state: "failed" },
        { text: "Type “swim bag”", state: "done" },
        { text: "Tap “Save”", state: "done" },
      ],
      done: 5,
      total: null, // the operator doesn't know how many it will take
    });
  });

  it("shows names the operator cut as cut, and typed words without a field", () => {
    const [name, words] = ["a".repeat(30), "b".repeat(24)];
    const { steps } = homeTask(
      phone([step("tap", `tap[1] "${name}" — ok${ms}`), step("type", `type "${words}" — ok${ms}`)]),
    );
    expect(steps.map((s) => s.text)).toEqual([`Tap “${name}…”`, `Type “${words}…”`]);
  });

  it("forgets the app after going to the Home screen", () => {
    const items = [step("open_app", `open_app Clock — ok${ms}`), step("home", `home — ok${ms}`)];
    expect(homeTask(phone(items)).app).toBeNull();
  });

  it("says what is going on now only when the task says so", () => {
    const now = (items, more) =>
      homeTask(phone(items, more)).steps.filter((s) => s.state === "now");
    expect(now([])).toEqual([]);
    expect(now([], { status: "verifying" })[0].text).toBe("Checking that it worked");
    expect(now([step("ask", "asking your OK to send a message")])[0].text).toBe(
      "Waiting for your OK to send a message",
    );
    // Answered: the next line follows it.
    expect(
      now([
        step("ask", "asking you: Which one? (A / B)"),
        step("ask", 'asked "Which" → the user chose "A"'),
      ]),
    ).toEqual([]);
  });

  it("uses the TV's, the PC's and a chat turn's own lines", () => {
    const pc = homeTask({
      kind: "computer",
      goal: "Open the report",
      status: "running",
      items: [
        { kind: "step", line: "Opened Word.", ok: true },
        { kind: "step", line: "⏳ rate limited — waiting 5s", ok: true },
        { kind: "step", line: "✗ no such file", ok: false },
      ],
    });
    expect(pc.steps).toEqual([
      { text: "Opened Word.", state: "done" },
      { text: "No such file", state: "failed" },
    ]);
    expect(pc.total).toBeNull();
    const tv = [step("keys", "pressed down, ok"), step("wait", "waited")];
    expect(homeTask({ kind: "tv", goal: "Netflix", items: tv }).steps).toHaveLength(1);
    const turn = homeTask({
      kind: "workflow",
      goal: "Plan",
      items: [step(undefined, "Saved it.\nMore")],
    });
    expect(turn.steps[0].text).toBe("Saved it.");
  });

  it("has a total only for a list that came with the task", () => {
    const plan = ["Open it", { description: "Change it" }, "Save it"];
    const task = homeTask({ kind: "computer", goal: "x", status: "running", plan, currentStep: 2 });
    expect(task.steps.map((s) => s.state)).toEqual(["done", "now", "todo"]);
    expect([task.done, task.total]).toEqual([1, 3]);
    // The operator's outline is a guess it changes on the way.
    expect(homeTask(phone([], { outline: ["a", "b"] })).total).toBeNull();
    expect(homeTask(undefined)).toBeNull();
  });
});

describe("a whole day, for the Today page", () => {
  const day = (sources, offset = 0) => dayEvents(sources, NOW, offset);

  it("keeps what has passed and what is coming, midnight to midnight, soonest first", () => {
    const agenda = {
      wednesday: [
        row("18:00", "Call Nina"),
        row("12:30", "Lunch"),
        row("9:00", "Old", "2026-12-16"),
      ],
      thursday: [row("08:00", "Dentist", "2026-12-24")],
    };
    expect(day({ agenda }).map((e) => [e.label, e.past])).toEqual([
      ["Lunch", true],
      ["Call Nina", false],
    ]);
    expect(day({ agenda }, 1).map((e) => e.label)).toEqual(["Dentist"]);
    expect(day({ agenda })[1]).toMatchObject({ day: "wednesday", item: { task: "Call Nina" } });
  });

  it("shows a reminder that is on the agenda too once, with what cancels it", () => {
    const agenda = { wednesday: [row("22:30", "Reminder: Put the bins out")] };
    const reminders = [{ id: "r1", text: "Put the bins out", at: at(22, 30) }];
    const both = day({ agenda, reminders });
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ source: "reminder", id: "r1", label: "Put the bins out" });
    expect(both[0].item).toBeTruthy();
    // Rung, or never set: the row alone says it was one.
    expect(day({ agenda })[0]).toMatchObject({ source: "agenda", rings: true });
  });

  it("says a routine ran only when it did", () => {
    const due = (more) => day({ routines: [routine("stretch", "09:00", more)] })[0];
    expect(due({ lastRun: "2026-12-23" })).toMatchObject({ past: true });
    expect(due({ lastRun: "2026-12-23" }).missed).toBeFalsy();
    expect(due({ lastRun: "2026-12-22" }).missed).toBe(true);
  });

  it("has what a mission's last check found, and its next one", () => {
    const checked = mission({
      time: "16:00",
      lastRun: "2026-12-23",
      log: [
        {
          date: "2026-12-23",
          at: at(16, 1),
          status: "on_track",
          report: "",
          note: "No change today",
        },
      ],
    });
    expect(day({ missions: [checked] })).toMatchObject([
      { source: "mission", past: true, status: "on_track", note: "No change today" },
    ]);
    expect(day({ missions: [checked] }, 1)).toMatchObject([{ source: "mission", past: false }]);
  });

  it("keeps things with no time on a clock, and reminders past tomorrow, for their own lists", () => {
    const agenda = { wednesday: [row("sometime", "Water the plants"), row("18:00", "Call Nina")] };
    expect(untimedRows(agenda, NOW)).toMatchObject([
      { label: "Water the plants", when: "sometime" },
    ]);
    const far = { id: "r9", text: "Call the office", at: at(17, 0, 30) };
    expect(laterReminders([far, { id: "r8", text: "Lease", at: at(9, 0, 24) }], NOW)).toMatchObject(
      [{ id: "r9" }],
    );
  });
});
