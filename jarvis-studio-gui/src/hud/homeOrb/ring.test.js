import { describe, expect, it } from "vitest";
import { clockDeg, dayRing, dialReach, polar, ringFor, stepRing } from "./ring";

const at = (h, m = 0, day = 10) => new Date(2026, 5, day, h, m).getTime();
const event = (h, m, day) => ({ at: at(h, m, day), time: `${h}:${String(m).padStart(2, "0")}` });
const room = { r: 108, left: 180, right: 180 };
const strokes = (d) => (d.match(/M/g) ?? []).length;

describe("the day's ring", () => {
  it("lights the minutes between now and the next event, and no others", () => {
    const ring = dayRing({ now: at(17, 24), events: [event(18, 0), event(22, 30)] }, room);
    // 17:24 is at 162 degrees, 18:00 at 180: only 168 and 174 lie between.
    expect(strokes(ring.until)).toBe(2);
    expect(ring.until).toContain(polar(168, 115).join(" "));
    // 60 marks, less the one now covers
    expect(strokes(ring.minutes + ring.hours + ring.until)).toBe(59);
    expect(ring.dots).toEqual([polar(180, 118.5), polar(315, 118.5)]);
    expect(ring.labels.map((l) => l.text)).toEqual(["18:00", "22:30"]);
  });

  it("carries on over midnight and over the top of the face", () => {
    const ring = dayRing({ now: at(23, 45), events: [event(0, 15, 11)] }, room);
    expect(clockDeg(at(23, 45))).toBe(352.5);
    expect(strokes(ring.until)).toBe(3); // 354, 0 and 6
    expect(ring.dots).toEqual([polar(7.5, 118.5)]);
  });

  it("leaves out what is over, and what would lie on now again after a whole turn", () => {
    const now = at(8);
    const ring = (...events) => dayRing({ now, events }, room).dots.length;
    expect(ring(event(7, 59), event(8, 0))).toBe(0);
    expect(ring(event(20, 0))).toBe(0);
    expect(ring(event(19, 55))).toBe(0);
    expect(ring(event(19, 45))).toBe(1);
    expect(dayRing({ now, events: [event(20, 30)] }, room).until).toBe("");
  });

  it("marks one place once", () => {
    const ring = dayRing({ now: at(8), events: [event(9, 0), event(9, 1), event(9, 30)] }, room);
    expect(ring.dots).toHaveLength(2);
  });

  it("keeps labels 14px, on a 360px screen and off each other at every hour and size", () => {
    for (const r of [48, 78, 108]) {
      for (let h = 0; h < 12; h++) {
        for (const time of ["22:30", "6:00 PM"]) {
          const events = [0, 35, 60, 400].map((m) => ({ at: at(h, 30) + m * 60_000, time }));
          const { labels } = dayRing({ now: at(h, 0), events }, { ...room, r });
          expect(labels.length).toBeGreaterThan(0);
          const boxes = labels.map((l) => {
            expect((l.size * r) / 100).toBeCloseTo(14, 0);
            const w = ((l.text.length * 0.6 * l.size) / 100) * r;
            return { x: 180 + (l.x * r) / 100, y: (l.y * r) / 100 - 5, w };
          });
          boxes.forEach((b, i) => {
            expect(b.x - b.w / 2).toBeGreaterThanOrEqual(4);
            expect(b.x + b.w / 2).toBeLessThanOrEqual(356);
            expect(Math.abs(b.y) + 7).toBeLessThanOrEqual(dialReach(r) + 1);
            for (const o of boxes.slice(i + 1)) {
              const clear = Math.abs(o.x - b.x) >= (o.w + b.w) / 2 || Math.abs(o.y - b.y) >= 11;
              expect(clear).toBe(true);
            }
          });
        }
      }
    }
  });

  it("says 6:00 for 6:00 PM", () => {
    const events = [{ at: at(18), time: "6:00\u202fPM" }];
    expect(dayRing({ now: at(17), events }, room).labels[0].text).toBe("6:00");
  });
});

describe("the steps' ring", () => {
  it("has one arc for each step of a known plan", () => {
    const ring = stepRing({ done: 3, total: 5, running: true });
    expect([ring.done, ring.now, ring.todo].map(strokes)).toEqual([3, 1, 1]);
    expect(strokes(stepRing({ done: 5, total: 5, running: true }).done)).toBe(5);
    expect(stepRing({ done: 5, total: 5, running: true }).now).toBe("");
    expect(strokes(stepRing({ done: 2, total: 5, running: false }).todo)).toBe(3);
  });

  it("never shows a place for a step it doesn't know about", () => {
    for (const done of [0, 1, 12, 60, 90, 500]) {
      const ring = stepRing({ done, total: null, running: true });
      expect(ring.kind).toBe("tally");
      expect(ring.todo).toBeUndefined();
      expect(strokes(ring.done)).toBe(Math.min(done, 120));
      expect(strokes(ring.now)).toBe(1);
      // An open bunch, centred on the top: a closed ring would look finished.
      expect(ring.spin).toBeGreaterThanOrEqual(-150);
    }
  });

  it("draws nothing for a task without a step yet, or without a model", () => {
    expect(ringFor({ kind: "steps", done: 0, total: null, running: false }, room)).toBeNull();
    expect(ringFor(null, room)).toBeNull();
  });

  it("makes one line of a plan too long to count", () => {
    const ring = stepRing({ done: 40, total: 80, running: true });
    expect([ring.done, ring.todo].map(strokes)).toEqual([1, 1]);
  });
});
