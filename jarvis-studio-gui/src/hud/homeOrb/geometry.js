/* geometry.js — what the orb is made of: 238 strands on five sheets, and 7,620 points of
   dust. Everything is in one vertex buffer; the index lists decide how much of it is drawn.
   Both lists are ordered so that drawing only their beginning gives a thinner orb of the
   same shape, which is how it gets cheaper without building anything again. */

const SPHERE = { strands: [58, 44, 44], steps: 130 }; // closed loops round the sphere
const BAND = { strands: [46, 46], steps: 72 }; // open lines across its face
const DUST = { sphere: 4600, band: 2600, around: 420 };
const TAU = 6.2831853;

/** 0..n-1 with an even half first, both ends included: the edges of a sheet are its brightest
 *  part, so a thinner sheet must keep them. */
export function halfFirst(n) {
  const half = Math.ceil(n / 2);
  const first = Array.from({ length: half }, (_, i) => Math.round((i * (n - 1)) / (half - 1)));
  const taken = new Set(first);
  return { first, rest: Array.from({ length: n }, (_, i) => i).filter((i) => !taken.has(i)) };
}

/** The strands. Vertex: x along the strand, across the sheet (-.5..5), sheet, whiteness. */
export function makeLines() {
  const sheets = [
    ...SPHERE.strands.map((n) => ({ n, steps: SPHERE.steps, closed: true })),
    ...BAND.strands.map((n) => ({ n, steps: BAND.steps, closed: false })),
  ];
  const verts = new Float32Array(4 * sheets.reduce((sum, s) => sum + s.n * (s.steps + 1), 0));
  const firsts = [],
    rests = [];
  let at = 0;
  sheets.forEach((s, sheet) => {
    const base = at / 4;
    for (let j = 0; j < s.n; j++) {
      for (let i = 0; i <= s.steps; i++) {
        verts[at++] = s.closed ? (i / s.steps) * TAU : (i / s.steps) * 2 - 1;
        verts[at++] = j / (s.n - 1) - 0.5;
        verts[at++] = sheet;
        verts[at++] = s.closed && j % 4 === 0 ? 0.8 : 0;
      }
    }
    const { first, rest } = halfFirst(s.n);
    const strand = (j) => ({ from: base + j * (s.steps + 1), steps: s.steps });
    firsts.push(...first.map(strand));
    rests.push(...rest.map(strand));
  });
  const all = [...firsts, ...rests];
  const list = (every) => {
    const index = new Uint16Array(all.reduce((sum, s) => sum + (2 * s.steps) / every, 0));
    let half = 0,
      n = 0;
    all.forEach((s, k) => {
      if (k === firsts.length) half = n;
      for (let i = 0; i < s.steps; i += every) {
        index[n++] = s.from + i;
        index[n++] = s.from + i + every;
      }
    });
    return { index, half };
  };
  // `coarse` joins every second point: enough for a small orb, half the work.
  return {
    verts,
    fine: list(1),
    coarse: list(2),
    thin: all.length / firsts.length,
  };
}

/** The dust, 6 numbers a point: x, y, z on the sphere (or u, across, band), kind; size, light.
 *  Shuffled, so that the first n points are a thinner version of all of it. */
export function makeDust() {
  let seed = 87;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const n = DUST.sphere + DUST.band + DUST.around;
  const pts = new Float32Array(n * 6);
  let at = 0;
  const put = (x, y, z, kind, size, light) => {
    pts[at] = x;
    pts[at + 1] = y;
    pts[at + 2] = z;
    pts[at + 3] = kind;
    pts[at + 4] = size;
    pts[at + 5] = light;
    at += 6;
  };
  for (let i = 0; i < DUST.sphere; i++) {
    const y = 1 - (2 * (i + 0.5)) / DUST.sphere,
      r = Math.sqrt(1 - y * y),
      a = i * 2.39996;
    put(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1 + rnd() ** 4 * 1.7, 0.25 + rnd() * 0.75);
  }
  for (let i = 0; i < DUST.band; i++) {
    put(2 * rnd() - 1, rnd() - 0.5, i % 2, 1, 0.9 + rnd() ** 4 * 1.4, 0.15 + rnd() * 0.5);
  }
  for (let i = 0; i < DUST.around; i++) {
    const a = rnd() * TAU,
      r = 1.03 + rnd() ** 2 * 0.42;
    put(Math.cos(a) * r, Math.sin(a) * r, 0, 2, 0.9 + rnd() ** 4 * 1.5, rnd() ** 2 * 0.9);
  }
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    for (let k = 0; k < 6; k++) {
      const held = pts[i * 6 + k];
      pts[i * 6 + k] = pts[j * 6 + k];
      pts[j * 6 + k] = held;
    }
  }
  return { pts, count: n };
}
