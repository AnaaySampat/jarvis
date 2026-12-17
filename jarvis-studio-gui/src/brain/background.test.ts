import { describe, expect, it, vi } from "vitest";
import {
  agendaDayFor,
  applyBackgroundTurns,
  backgroundDisplay,
  backgroundReply,
  cleanTurns,
} from "./background";
import type { BackgroundTurnRecord } from "./platform";

const turn = (over: Partial<BackgroundTurnRecord> = {}): BackgroundTurnRecord => ({
  source: "whatsapp",
  sender: "Dad",
  request: "set a timer for 10 minutes",
  reply: "I sent a timer for 10 minutes to your Clock app; check there that it started.",
  code: "done",
  at: 1,
  reminders: [],
  ...over,
});

describe("background turns", () => {
  it("shows who asked and says the phone answered it", () => {
    expect(backgroundDisplay(turn())).toBe("💬 WhatsApp from Dad: set a timer for 10 minutes");
    expect(backgroundDisplay(turn({ source: "telegram", sender: "Pratik" }))).toContain(
      "Telegram from Pratik",
    );
    expect(backgroundDisplay(turn({ source: "routine", sender: "Bedtime" }))).toContain(
      "Routine Bedtime",
    );
    expect(backgroundReply(turn())).toContain("while JARVIS was closed");
  });

  it("files a reminder on the agenda only within the coming week", () => {
    const now = new Date(2026, 11, 17, 14, 0); // Thursday
    expect(agendaDayFor("2026-12-17", now)).toBe("today");
    expect(agendaDayFor("2026-12-18", now)).toBe("tomorrow");
    expect(agendaDayFor("2026-12-21", now)).toBe("monday");
    expect(agendaDayFor("2026-12-30", now)).toBeNull();
    expect(agendaDayFor("2026-12-16", now)).toBeNull();
    expect(agendaDayFor("soon", now)).toBeNull();
  });

  it("drops rows it can't read and never shows an empty answer", () => {
    expect(cleanTurns(null)).toEqual([]);
    expect(cleanTurns([{ source: "whatsapp" }, turn({ reply: "  " }), turn()])).toHaveLength(1);
  });

  it("adds agenda rows, counts a routine's run and shows each turn once", async () => {
    const show = vi.fn(async () => {});
    const addAgenda = vi.fn(() => true);
    const markRoutine = vi.fn(async () => {});
    const n = await applyBackgroundTurns(
      [
        turn({ reminders: [{ date: "2026-12-18", time: "09:00", text: "call the bank" }] }),
        turn({ source: "routine", sender: "Bedtime", date: "2026-12-17" }),
      ],
      { show, addAgenda, markRoutine, now: () => new Date(2026, 11, 17, 14, 0) },
    );
    expect(n).toBe(2);
    expect(addAgenda).toHaveBeenCalledWith("tomorrow", "09:00", "Reminder: call the bank");
    expect(markRoutine).toHaveBeenCalledWith("Bedtime", "2026-12-17");
    expect(show).toHaveBeenCalledTimes(2);
  });
});
