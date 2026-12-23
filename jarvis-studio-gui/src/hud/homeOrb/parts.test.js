import { describe, expect, it } from "vitest";
import { cssRgb, orbColours, readable } from "./colour";
import { halfFirst, makeDust, makeLines } from "./geometry";
import { createPace, LEVELS, startLevel } from "./pace";

describe("the orb's second colour", () => {
  const light = (hex) => cssRgb(orbColours(hex)[1]);
  it("sits beside the accent on the wheel", () => {
    expect(light("#48e5ff")).toBe("rgb(71 119 255)"); // cyan: blue
    const [r, g, b] = orbColours("#ffc16d")[1]; // amber: orange, not green
    expect(r).toBe(1);
    expect(g).toBeLessThan(0.6);
    expect(b).toBeLessThan(0.4);
  });
  it("is blue for a white or grey accent, and copes with what isn't a colour", () => {
    expect(light("#ffffff")).toBe("rgb(133 168 255)");
    expect(light("#0ef")).toBe(light("#00eeff"));
    for (const odd of [undefined, "", "red", "#12"]) expect(light(odd)).toBe(light("#00e5ff"));
  });
});

describe("the orb's geometry", () => {
  const lines = makeLines();
  const { pts, count } = makeDust();

  it("is the design's 238 strands, each point stored once", () => {
    expect(lines.fine.index).toHaveLength(51208);
    expect(lines.verts.length / 4).toBe(146 * 131 + 92 * 73);
    expect(Math.max(...lines.fine.index)).toBe(lines.verts.length / 4 - 1);
    expect(lines.verts.length / 4).toBeLessThan(65536); // what a 16-bit index can reach
  });

  it("keeps the shape when only the first half is drawn", () => {
    for (const n of [44, 46, 58]) {
      const { first, rest } = halfFirst(n);
      expect([first[0], first.at(-1)]).toEqual([0, n - 1]);
      expect([...first, ...rest].sort((a, b) => a - b)).toEqual([...Array(n).keys()]);
    }
    for (const list of [lines.fine, lines.coarse]) {
      expect(list.index.length / list.half).toBeCloseTo(lines.thin, 1);
      const sheets = new Set();
      for (const i of list.index.subarray(0, list.half)) sheets.add(lines.verts[i * 4 + 2]);
      expect(sheets.size).toBe(5);
    }
    expect(lines.coarse.index).toHaveLength(lines.fine.index.length / 2);
  });

  it("spreads the first third of the dust over the whole orb", () => {
    expect(count).toBe(7620);
    const some = { 0: 0, 1: 0, 2: 0 };
    let up = 0;
    for (let i = 0; i < count / 3; i++) {
      some[pts[i * 6 + 3]]++;
      if (pts[i * 6 + 3] === 0 && pts[i * 6 + 1] > 0) up++;
    }
    expect(some[0] / (count / 3)).toBeCloseTo(4600 / 7620, 1);
    expect(some[2]).toBeGreaterThan(80);
    expect(up / some[0]).toBeCloseTo(0.5, 1);
  });
});

describe("stepping down", () => {
  const run = (pace, ms, seconds) => {
    let changes = 0;
    for (let t = 0; t < seconds * 1000; t += ms) if (pace.frame(ms)) changes++;
    return changes;
  };

  it("leaves a phone that keeps up alone", () => {
    const pace = createPace();
    expect(run(pace, 33.4, 120)).toBe(0);
    expect(pace.level).toBe(0);
  });

  it("goes down while it can't keep up, and never back up", () => {
    const pace = createPace();
    run(pace, 50, 4.5);
    expect(pace.level).toBe(1);
    run(pace, 33.4, 600);
    expect(pace.level).toBe(1);
    run(pace, 50, 60);
    expect(pace.level).toBe(LEVELS.length - 1);
    expect(run(pace, 500, 60)).toBe(0);
  });

  it("goes down two at a time when it's hopeless", () => {
    const pace = createPace();
    run(pace, 120, 4.5);
    expect(pace.level).toBe(2);
  });

  it("isn't fooled by a busy moment, a stall or a pause", () => {
    const pace = createPace();
    run(pace, 33.4, 3);
    run(pace, 60, 1.4); // one bad window
    run(pace, 33.4, 5);
    pace.frame(5000);
    run(pace, 33.4, 5);
    for (let i = 0; i < 20; i++) {
      run(pace, 60, 2);
      pace.rest();
    }
    expect(pace.level).toBe(0);
  });

  it("starts without antialiasing where pixels are too fine to need it", () => {
    expect([1, 2, 2.625, 3].map((d) => LEVELS[startLevel(d)].smooth)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});

it("keeps the accent for words as it is, unless it can't be read on the home", () => {
  expect(readable("#00e5ff")).toBe("rgb(0 229 255)");
  expect(readable("#ff9f43")).toBe("rgb(255 159 67)");
  const light = (css) =>
    css.match(/\d+/g).reduce((sum, v, i) => {
      const c = v / 255;
      return (
        sum +
        [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  for (const hex of ["#000000", "#1a1aff", "#7a0000"]) {
    const contrast = (light(readable(hex)) + 0.05) / (light("rgb(6 10 16)") + 0.05);
    expect(contrast, hex).toBeGreaterThan(4.5);
  }
});
