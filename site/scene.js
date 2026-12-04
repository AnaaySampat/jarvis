/* scene.js — the particle world behind the page, in raw WebGL like the app's own
   src/hud/Depth.jsx. One cloud of points is JARVIS's home-screen sphere (the same
   Fibonacci sphere and segmented rings). As each [data-shape] section reaches the middle of
   the screen it re-forms into a phone, a monitor, a TV, the sphere again, and last all
   three devices around a small core with light running both ways between them; the camera
   swings to a new angle for each. It floats over a projector pad, keeps the middle sharp
   and blurs what's near and far, shies away from the mouse and ripples on a click.
   [data-mood], [data-tint] and [data-glyph] elements change it on hover, and `director`
   lets talk.js do the same. Scrolling stays native; the scroll position only picks the
   shape. No WebGL → html.no-gl, and the CSS glow behind the canvas shows instead. */

/** What the rest of the page can ask of the scene. A value beats hover; null lets go. */
export const director = { mood: null, tint: null, glyph: null, level: 0, poke() {} };

const canvas = document.getElementById("scene");
let gl = null;
try {
  gl = canvas.getContext("webgl", { antialias: false, alpha: true, premultipliedAlpha: true });
} catch {
  gl = null;
}

const CYAN = [0, 229 / 255, 1];
const MOODS = {
  idle: { spin: 0.25, energy: 0.15, cam: 5.0, warp: 0.6, time: 1 },
  listening: { spin: 0.5, energy: 1.0, cam: 4.1, warp: 1.4, time: 1 },
  speaking: { spin: 0.4, energy: 0.8, cam: 4.6, warp: 1.0, time: 1 },
  dance: { spin: 0.9, energy: 1.3, cam: 4.4, warp: 2.4, time: 1 },
  stop: { spin: 0, energy: 0, cam: 5.3, warp: 0, time: 0 }, // everything halts, like the app's STOP
};
const small = () => innerWidth < 900;
const N = small() ? 2600 : 4200; // points per shape
const DUST = small() ? 260 : 450;
const DUST_DEPTH = 24;
const STREAMS = small() ? 180 : 300;
const SPARKS = small() ? 90 : 160;
const FRAME_MIN_MS = small() ? 1000 / 30 : 0;
const FLOOR = -1.18;
const CORE = [0, 0.1, 0];
// The finale: [x, y, z, scale] of the phone, the PC and the TV around a small core.
const DEVICES = [
  [-1.75, -0.3, 0.55, 0.42],
  [1.75, -0.05, 0.3, 0.36],
  [-0.05, 0.32, -1.8, 0.34],
];
// Camera [yaw, pitch, slow orbit either way] for each shape: sphere, phone, PC, TV, sphere, finale.
const CAMS = [
  [0, 0.26, 0.4],
  [-0.4, 0.12, 0],
  [0.3, 0.15, 0],
  [-0.2, 0.1, 0],
  [0.2, 0.24, 0.35],
  [0, 0.5, 0.75],
];
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const hex = (h) => h && [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

/* ---------- shapes: N points each, sampled evenly along outlines ---------- */

function shuffle(out) {
  // So each point flies to a random spot of the next shape.
  for (let i = out.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Points spread evenly by length along polylines, plus a share scattered over rectangles. */
function shape(paths, fills = [], fillShare = 0) {
  const segs = [];
  let total = 0;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      segs.push({ a, b, start: total, len });
      total += len;
    }
  }
  const nFill = fills.length ? Math.round(N * fillShare) : 0;
  const out = [];
  for (let i = 0, s = 0; i < N - nFill; i++) {
    const d = ((i + Math.random()) / (N - nFill)) * total;
    while (s < segs.length - 1 && segs[s].start + segs[s].len < d) s++;
    const { a, b, start, len } = segs[s];
    const t = len ? (d - start) / len : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  for (let i = 0; i < nFill; i++) {
    const [x0, y0, x1, y1, z] = fills[i % fills.length];
    out.push([lerp(x0, x1, Math.random()), lerp(y0, y1, Math.random()), z]);
  }
  return shuffle(out);
}

function rrect(cx, cy, w, h, r, z) {
  const pts = [];
  const hw = w / 2 - r,
    hh = h / 2 - r;
  const corners = [
    [hw, hh, 0],
    [-hw, hh, Math.PI / 2],
    [-hw, -hh, Math.PI],
    [hw, -hh, Math.PI * 1.5],
  ];
  for (const [x, y, a0] of corners) {
    for (let k = 0; k <= 8; k++) {
      const a = a0 + (k / 8) * (Math.PI / 2);
      pts.push([cx + x + Math.cos(a) * r, cy + y + Math.sin(a) * r, z]);
    }
  }
  pts.push(pts[0]);
  return pts;
}

/** An ellipse (a circle when ry is left out), turned by rot, from angle a0 to a1. */
function arc(cx, cy, r, z, a0 = 0, a1 = Math.PI * 2, ry = r, rot = 0) {
  const pts = [];
  const c = Math.cos(rot),
    s = Math.sin(rot);
  for (let k = 0; k <= 48; k++) {
    const a = a0 + ((a1 - a0) * k) / 48;
    const x = Math.cos(a) * r,
      y = Math.sin(a) * ry;
    pts.push([cx + x * c - y * s, cy + x * s + y * c, z]);
  }
  return pts;
}

const line = (x0, y0, x1, y1, z) => [
  [x0, y0, z],
  [x1, y1, z],
];
const poly = (z, ...xy) => xy.map(([x, y]) => [x, y, z]);
/** The same outlines at the front and the back, so a flat icon has some depth. */
const both = (f, z = 0.05) => [...f(z), ...f(-z)];

function sphere(n = N) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - ((i + 0.5) / n) * 2,
      r = Math.sqrt(1 - y * y),
      phi = i * 2.399963;
    out.push([Math.cos(phi) * r, y, Math.sin(phi) * r]);
  }
  return out;
}

// The phone shows JARVIS's own home: the sphere, a greeting, two suggestions, the bar and its orb.
function phone() {
  const z = 0.06;
  return shape(
    [
      rrect(0, 0, 1.0, 2.05, 0.16, z),
      rrect(0, 0, 1.0, 2.05, 0.16, -z),
      rrect(0, 0, 0.9, 1.95, 0.12, z),
      arc(0, 0.5, 0.2, z),
      arc(0, 0.5, 0.29, z, 0.3, 2.5),
      arc(0, 0.5, 0.29, z, 3.4, 5.7),
      line(-0.36, 0.1, 0.22, 0.1, z),
      line(-0.36, 0.0, 0.06, 0.0, z),
      rrect(0, -0.26, 0.74, 0.16, 0.05, z),
      rrect(0, -0.48, 0.74, 0.16, 0.05, z),
      rrect(0, -0.8, 0.78, 0.17, 0.085, z),
      arc(0.29, -0.8, 0.05, z),
      [
        [0.505, 0.35, 0],
        [0.505, 0.62, 0],
      ],
    ],
    [[-0.4, -0.9, 0.4, 0.9, z]],
    0.06,
  );
}

// A monitor showing a window and a taskbar: the paired Windows PC.
function monitor() {
  const z = 0.04,
    y = 0.3;
  const base = [];
  for (let k = 0; k <= 48; k++) {
    const a = (k / 48) * Math.PI * 2;
    base.push([Math.cos(a) * 0.6, -0.95, -0.05 + Math.sin(a) * 0.28]);
  }
  return shape(
    [
      rrect(0, y, 2.8, 1.65, 0.05, z),
      rrect(0, y, 2.8, 1.65, 0.05, -z),
      rrect(0, y + 0.03, 2.66, 1.47, 0.02, z),
      rrect(-0.3, y + 0.12, 1.5, 0.95, 0.03, z),
      line(-1.05, y + 0.5, 0.45, y + 0.5, z),
      rrect(0.82, y - 0.05, 0.6, 0.5, 0.02, z),
      line(-1.3, y - 0.6, 1.3, y - 0.6, z),
      line(-0.1, y - 0.83, -0.1, -0.95, -0.05),
      line(0.1, y - 0.83, 0.1, -0.95, -0.05),
      base,
    ],
    [[-1.3, y - 0.7, 1.3, y + 0.76, z]],
    0.05,
  );
}

// A TV playing something: a play button and a progress bar, on two feet.
function tv() {
  const z = 0.03,
    y = 0.12;
  return shape(
    [
      rrect(0, y, 3.3, 1.86, 0.03, z),
      rrect(0, y, 3.3, 1.86, 0.03, -z),
      rrect(0, y, 3.2, 1.76, 0.015, z),
      arc(0, y + 0.08, 0.34, z),
      poly(z, [-0.12, y + 0.26], [-0.12, y - 0.1], [0.2, y + 0.08], [-0.12, y + 0.26]),
      line(-1.4, y - 0.62, 1.4, y - 0.62, z),
      line(-1.4, y - 0.6, -0.35, y - 0.6, z),
      line(-1.4, y + 0.7, -0.7, y + 0.7, z),
      [
        [-1.25, y - 0.93, 0],
        [-1.38, -1.08, 0.14],
      ],
      [
        [-1.25, y - 0.93, 0],
        [-1.38, -1.08, -0.14],
      ],
      [
        [1.25, y - 0.93, 0],
        [1.38, -1.08, 0.14],
      ],
      [
        [1.25, y - 0.93, 0],
        [1.38, -1.08, -0.14],
      ],
    ],
    [[-1.6, y - 0.88, 1.6, y + 0.88, z]],
    0.05,
  );
}

// The finale: a small core with the phone, PC and TV around it (points borrowed from each).
function constellation(S) {
  const nCore = Math.round(N * 0.4),
    nDev = Math.floor((N - nCore) / 3);
  const out = sphere(nCore).map(([x, y, z]) => [x * 0.55 + CORE[0], y * 0.55 + CORE[1], z * 0.55 + CORE[2]]);
  DEVICES.forEach(([cx, cy, cz, s], k) => {
    const n = k < 2 ? nDev : N - nCore - 2 * nDev;
    for (let i = 0; i < n; i++) out.push([S[k + 1][i][0] * s + cx, S[k + 1][i][1] * s + cy, S[k + 1][i][2] * s + cz]);
  });
  return shuffle(out);
}

/* Icons the cloud can become: for "Things to say" on hover, and for talk.js. */
const GLYPHS = {
  torch: () =>
    shape(
      [
        ...both((z) => [
          rrect(0, -0.55, 0.34, 1.0, 0.06, z),
          poly(z, [-0.17, -0.05], [-0.32, 0.32], [0.32, 0.32], [0.17, -0.05]),
          line(-0.07, -0.3, 0.07, -0.3, z),
        ]),
        arc(0, 0.34, 0.32, 0.05, 0, Math.PI * 2, 0.06),
        ...[-3, -2, -1, 0, 1, 2, 3].map((k) => line(k * 0.08, 0.42, k * 0.3, 1.2, 0)),
      ],
      [[-0.28, 0.3, 0.28, 0.38, 0.05]],
      0.08,
    ),
  clock: () =>
    shape([
      ...both((z) => [arc(0, -0.1, 0.72, z)]),
      arc(0, -0.1, 0.62, 0.05),
      ...Array.from({ length: 12 }, (_, k) => {
        const a = (k * Math.PI) / 6;
        return line(Math.cos(a) * 0.48, -0.1 + Math.sin(a) * 0.48, Math.cos(a) * 0.56, -0.1 + Math.sin(a) * 0.56, 0.05);
      }),
      line(0, -0.1, 0, 0.32, 0.05), // seven o'clock
      line(0, -0.1, -0.15, -0.36, 0.05),
      arc(-0.5, 0.58, 0.22, 0, 0.5, 3.6),
      arc(0.5, 0.58, 0.22, 0, -0.46, 2.64),
      line(-0.42, -0.68, -0.58, -0.95, 0),
      line(0.42, -0.68, 0.58, -0.95, 0),
    ]),
  home: () =>
    shape([
      ...both((z) => [
        poly(z, [-0.9, 0.05], [0, 0.82], [0.9, 0.05]),
        poly(z, [-0.66, 0.24], [-0.66, -0.85], [0.66, -0.85], [0.66, 0.24]),
        poly(z, [0.4, 0.5], [0.4, 0.78], [0.58, 0.78], [0.58, 0.36]),
      ]),
      rrect(-0.26, -0.55, 0.3, 0.6, 0.03, 0.05),
      rrect(0.3, -0.25, 0.28, 0.28, 0.02, 0.05),
      arc(0.3, -0.25, 0.01, 0.05),
    ]),
  search: () =>
    shape([
      ...both((z) => [
        arc(-0.18, 0.22, 0.6, z),
        poly(z, [0.22, -0.26], [0.72, -0.8], [0.84, -0.68], [0.3, -0.16]),
      ]),
      arc(-0.18, 0.22, 0.5, 0.05),
      arc(-0.18, 0.22, 0.36, 0.05, 1.9, 2.9),
    ]),
  calc: () =>
    shape(
      [
        ...both((z) => [rrect(0, 0, 1.15, 1.7, 0.1, z)]),
        rrect(0, 0.52, 0.88, 0.36, 0.04, 0.05),
        ...[-0.33, -0.11, 0.11, 0.33].flatMap((x) => [0.1, -0.14, -0.38, -0.62].map((y) => rrect(x, y, 0.16, 0.14, 0.03, 0.05))),
      ],
      [[-0.4, 0.38, 0.4, 0.66, 0.05]],
      0.06,
    ),
  note: () =>
    shape(
      [
        ...both((z) => [
          arc(-0.42, -0.55, 0.24, z, 0, Math.PI * 2, 0.17, 0.4),
          arc(0.42, -0.35, 0.24, z, 0, Math.PI * 2, 0.17, 0.4),
          line(-0.2, -0.48, -0.2, 0.62, z),
          line(0.64, -0.28, 0.64, 0.82, z),
          poly(z, [-0.2, 0.62], [0.64, 0.82], [0.64, 0.64], [-0.2, 0.44], [-0.2, 0.62]),
        ]),
      ],
      [
        [-0.58, -0.62, -0.26, -0.48, 0],
        [0.26, -0.42, 0.58, -0.28, 0],
      ],
      0.1,
    ),
  chat: () =>
    shape(
      [
        ...both((z) => [rrect(0, 0.12, 1.7, 1.1, 0.3, z), poly(z, [-0.4, -0.43], [-0.62, -0.82], [-0.08, -0.43])]),
        arc(-0.38, 0.12, 0.08, 0.05),
        arc(0, 0.12, 0.08, 0.05),
        arc(0.38, 0.12, 0.08, 0.05),
      ],
      [
        [-0.44, 0.06, -0.32, 0.18, 0.05],
        [-0.06, 0.06, 0.06, 0.18, 0.05],
        [0.32, 0.06, 0.44, 0.18, 0.05],
      ],
      0.08,
    ),
};
const glyphCache = {};
const glyphData = (name) => (glyphCache[name] ??= new Float32Array(GLYPHS[name]().flat()));

/** Per vertex: 5 shapes × xyz, then kind and a 0..1 seed. Other kinds keep their own
    parameters in the first xyz. Kinds: 0 body, 1 ring, 2 dust, 3 stream, 4 pad, 5 spark. */
const STRIDE = 17;
function makeVertices() {
  const S = [sphere(), phone(), monitor(), tv()];
  S.push(constellation(S));
  const out = [];
  const rest = new Array(12).fill(0);
  const v = (s0, kind, seed = Math.random()) => out.push(...s0, ...rest, kind, seed);
  for (let i = 0; i < N; i++) out.push(...S[0][i], ...S[1][i], ...S[2][i], ...S[3][i], ...S[4][i], 0, Math.random());
  // Rings: radius, angle, ring index, as in Depth.jsx.
  for (let ring = 0; ring < 3; ring++) {
    const M = 240,
      segs = 5 + ring * 2;
    for (let j = 0; j < M; j++) {
      if (((j / M) * segs + ring * 0.3) % 1 > 0.62) continue; // gaps, like the HUD arcs
      v([1.45 + ring * 0.32, (j / M) * Math.PI * 2, ring], 1, j / M);
    }
  }
  // Streams: which device, which way, how far off the centre line.
  for (let k = 0; k < STREAMS; k++) v([k % 3, Math.random() < 0.5 ? 0 : 1, 0.015 + Math.random() * 0.05], 3);
  // The pad: rings on the floor, every other one broken into arcs.
  for (let k = 0; k < 7; k++) {
    const r = 0.35 + k * 0.22,
      M = Math.round(r * (small() ? 70 : 110));
    for (let j = 0; j < M; j++) {
      if (k % 2 && ((j / M) * (4 + k)) % 1 > 0.7) continue;
      v([r, (j / M) * Math.PI * 2, k], 4);
    }
  }
  for (let k = 0; k < SPARKS; k++) v([0.25 + Math.sqrt(Math.random()) * 0.9, Math.random() * Math.PI * 2, 0], 5);
  for (let k = 0; k < DUST; k++) {
    v([(Math.random() * 2 - 1) * 7, (Math.random() * 2 - 1) * 7, Math.random() * DUST_DEPTH], 2);
  }
  return new Float32Array(out);
}

/* ---------- shaders ---------- */

const vec3 = (p) => `vec3(${p.map((n) => n.toFixed(3)).join(", ")})`;
const DD = DUST_DEPTH.toFixed(1),
  DD2 = (DUST_DEPTH + 0.2).toFixed(1);

const VERT = `
attribute vec3 a_s0, a_s1, a_s2, a_s3, a_s4, a_g;
attribute vec2 a_meta;   // x: kind, y: seed 0..1
uniform float u_t, u_m, u_phase, u_travel, u_energy, u_cam, u_aspect, u_px, u_maxpt;
uniform float u_shift, u_lift, u_scale, u_dim, u_form, u_sway, u_glyph, u_yaw, u_pitch, u_blur, u_ptron;
uniform vec2 u_ptr;
uniform vec3 u_shock;    // xy: where, z: seconds since
varying float v_a, v_blur, v_hot;
const float FLOOR = ${FLOOR.toFixed(3)};
const vec3 CORE = ${vec3(CORE)};
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec3 rdir(float s) {     // a random direction per point, from its seed
  float u = fract(sin(s * 127.1) * 43758.5453) * 2.0 - 1.0;
  float a = fract(sin(s * 311.7) * 24634.6345) * 6.2831853;
  float r = sqrt(1.0 - u * u);
  return vec3(cos(a) * r, u, sin(a) * r);
}
float within(float i, float lo, float hi) { return step(lo - 0.5, i) * step(i, hi + 0.5); }
vec3 pick(float i, vec3 sph) {
  if (i < 0.5) return sph;
  if (i < 1.5) return a_s1;
  if (i < 2.5) return a_s2;
  if (i < 3.5) return a_s3;
  if (i < 4.5) return sph;
  return a_s4;
}
void main() {
  float kind = a_meta.x, seed = a_meta.y;
  float i0 = floor(u_m), f = u_m - i0;
  float gs = smoothstep(0.0, 1.0, f);
  float sphW = mix(within(i0, 0.0, 0.0) + within(i0, 4.0, 4.0), within(i0 + 1.0, 0.0, 0.0) + within(i0 + 1.0, 4.0, 4.0), gs);
  float devW = mix(within(i0, 1.0, 3.0), within(i0 + 1.0, 1.0, 3.0), gs);
  float conW = mix(within(i0, 5.0, 9.0), within(i0 + 1.0, 5.0, 9.0), gs);
  float padS = 1.0 + conW * 0.55;
  vec3 p;
  float a = 0.8, size = 2.2, hot = 0.12;
  if (kind < 0.5) {
    vec3 sph = a_s0;
    float w = sin(dot(sph, vec3(3.1, 2.3, 4.7)) * 2.0 + u_t * 3.0);
    sph *= 1.0 + u_energy * 0.07 * w;
    sph.xz = rot(u_phase) * sph.xz;
    sph.yz = rot(0.35) * sph.yz;
    vec3 dir = rdir(seed);
    float g = smoothstep(0.0, 1.0, clamp(f * 1.6 - seed * 0.6, 0.0, 1.0));
    p = mix(pick(i0, sph), pick(i0 + 1.0, sph), g);
    p += dir * sin(g * 3.14159) * 0.9;                    // they fly out between shapes
    p.xz = rot(u_sway * devW) * p.xz;
    float gg = smoothstep(0.0, 1.0, clamp(u_glyph * 1.6 - seed * 0.6, 0.0, 1.0));
    p = mix(p, a_g, gg) + dir * sin(gg * 3.14159) * 0.6; // and into an icon when asked
    float sy = 1.25 - fract(u_t * 0.2) * 2.7;             // a device's screen is being read
    float sv = (p.y - sy) * 9.0;
    float scan = exp(-sv * sv) * devW * (1.0 - gg);
    float form = smoothstep(0.0, 1.0, clamp(u_form * 1.6 - seed * 0.6, 0.0, 1.0));
    p = mix(dir * (3.0 + seed * 5.0), p, form);           // and in from the dust on load
    a = (0.8 + 0.45 * sphW * u_energy * w + 1.6 * scan) * u_dim;
    hot = 0.12 + scan * 0.6 + gg * 0.2;
  } else if (kind < 1.5) {
    float i = a_s0.z;
    float ang = a_s0.y + u_phase * (1.4 + 0.5 * i) * (mod(i, 2.0) < 0.5 ? 1.0 : -1.0);
    p = vec3(cos(ang), 0.0, sin(ang)) * a_s0.x * (1.0 + (1.0 - sphW) * 0.9);
    p.yz = rot(0.5 + i * 0.45) * p.yz;
    p.xy = rot(i * 0.9) * p.xy;
    a = 0.75 * sphW * (1.0 - u_glyph) * u_form * u_dim;
    size = 2.0;
  } else if (kind < 2.5) {
    p = a_s0;
    p.z = mod(a_s0.z + u_travel, ${DD}) + u_cam - ${DD2};
    a = 0.5 * smoothstep(0.0, 6.0, p.z - u_cam + ${DD2}) * smoothstep(0.2, 1.5, u_cam - p.z) * (0.6 + 0.4 * u_dim);
    size = 1.6;
    hot = 0.6;
  } else if (kind < 3.5) {
    vec3 dev = a_s0.x < 0.5 ? ${vec3(DEVICES[0].slice(0, 3))} : a_s0.x < 1.5 ? ${vec3(DEVICES[1].slice(0, 3))} : ${vec3(DEVICES[2].slice(0, 3))};
    float s = fract(seed + u_t * 0.22);
    s = a_s0.y > 0.5 ? 1.0 - s : s;                       // half go out, half come back
    vec3 mid = (CORE + dev) * 0.5 + vec3(0.0, 0.7, 0.0);
    p = mix(mix(CORE, mid, s), mix(mid, dev, s), s) + rdir(seed) * a_s0.z;
    a = 0.95 * conW * sin(s * 3.14159) * (1.0 - u_glyph) * u_dim;
    size = 2.0;
    hot = 0.5;
  } else if (kind < 4.5) {
    float ang = a_s0.y + u_phase * 0.25 * (mod(a_s0.z, 2.0) < 0.5 ? 1.0 : -1.0);
    p = vec3(cos(ang), 0.0, sin(ang)) * a_s0.x * padS + vec3(0.0, FLOOR, 0.0);
    a = 0.5 * (1.0 - smoothstep(1.0, 1.8, a_s0.x)) * u_form * u_dim;
    size = 1.7;
    hot = 0.25;
  } else {
    float h = fract(seed * 7.13 + u_t * 0.08);            // sparks rising off the pad
    float ang = a_s0.y + u_phase * 0.4;
    p = vec3(cos(ang) * a_s0.x * padS, FLOOR + h * 2.0, sin(ang) * a_s0.x * padS);
    a = 0.9 * sin(h * 3.14159) * (1.0 - h) * u_form * u_dim;
    size = 1.8;
    hot = 0.45;
  }
  bool dust = kind > 1.5 && kind < 2.5;
  float cw = dust ? 0.3 : 1.0;                            // the camera turns; far dust barely moves
  p.xz = rot(u_yaw * cw) * p.xz;
  p.yz = rot(u_pitch * cw) * p.yz;
  if (kind < 1.5) a *= 0.35 + 0.65 * smoothstep(-1.6, 1.6, p.z); // the far side is dimmer
  float z = u_cam - p.z;
  if (z < 0.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_a = 0.0; v_blur = 0.0; v_hot = 0.0; return; }
  float fs = 2.1 * min(u_aspect, 1.0);   // portrait: the width sets the scale
  float sh = dust ? 0.0 : 1.0;           // the dust fills the screen; the rest sits beside the text
  fs *= mix(1.0, u_scale, sh);
  vec2 ndc = vec2(p.x * fs / u_aspect / z + u_shift * sh, p.y * fs / z + u_lift * sh);
  if (!dust) {
    vec2 asp = vec2(u_aspect, 1.0);
    vec2 d = (ndc - u_ptr) * asp;
    float r = length(d) + 1e-4;
    ndc += d / r * 0.07 * exp(-r * r / 0.03) * u_ptron / asp;          // shy of the mouse
    vec2 sd = (ndc - u_shock.xy) * asp;
    float sr = length(sd) + 1e-4;
    float rd = (sr - u_shock.z * 2.4) / 0.1;           // never pow() a negative: NaN on many GPUs
    float ring = exp(-rd * rd) * exp(-u_shock.z * 1.3);
    ndc += sd / sr * 0.1 * ring / asp;                                  // a click ripples
    a *= 1.0 + ring * 4.0;
    hot += ring;
  }
  // Depth of field: sharp around the object, soft and wide nearer and (less) further.
  float blur = clamp(((p.z > 0.0 ? p.z : (dust ? 0.0 : -p.z * 0.35)) - 1.15) * u_blur, 0.0, 1.0);
  float grow = 1.0 + blur * 2.2;
  size *= grow;
  a /= pow(grow, 1.6);
  gl_Position = vec4(ndc * z, 0.0, z);
  gl_PointSize = min(size * u_px * 4.5 / z, u_maxpt);
  v_a = a;
  v_blur = blur;
  v_hot = hot;
}`;

const FRAG = `
precision mediump float;
uniform vec3 u_rgb;
varying float v_a, v_blur, v_hot;
void main() {
  float a = smoothstep(0.5, mix(0.1, 0.36, v_blur), length(gl_PointCoord - 0.5)) * v_a;
  vec3 c = mix(u_rgb, vec3(1.0), clamp(v_hot, 0.0, 1.0));
  gl_FragColor = vec4(c * a, a);
}`;

function compile(vert, frag) {
  const prog = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vert],
    [gl.FRAGMENT_SHADER, frag],
  ]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(prog, sh);
    gl.deleteShader(sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  return prog;
}

/* ---------- scroll → shape ---------- */

let anchors = [];
function measure() {
  anchors = [...document.querySelectorAll("[data-shape]")].map((el) => {
    const r = el.getBoundingClientRect();
    const d = el.dataset;
    return { y: r.top + scrollY + Math.min(r.height, innerHeight) / 2, m: +d.shape, dim: +(d.dim ?? 1), x: +(d.x ?? 1) };
  });
}
// A section's shape is whole once the section fills the screen (or, if it's shorter, once
// it's centred); between two, the morph runs through the middle 60%.
const ease = (t) => {
  t = Math.min(1, Math.max(0, (t - 0.2) / 0.6));
  return t * t * (3 - 2 * t);
};
function target() {
  if (!anchors.length) return { m: 0, dim: 1, x: 1 };
  const y = scrollY + innerHeight / 2;
  let a = anchors[0],
    b = a;
  for (const next of anchors) {
    b = next;
    if (y <= next.y) break;
    a = next;
  }
  const t = b.y > a.y ? ease((y - a.y) / (b.y - a.y)) : 0;
  return { m: lerp(a.m, b.m, t), dim: lerp(a.dim, b.dim, t), x: lerp(a.x, b.x, t) };
}

/* ---------- the loop ---------- */

if (!gl) {
  document.documentElement.classList.add("no-gl");
} else {
  const verts = makeVertices();
  const count = verts.length / STRIDE;
  const hover = { mood: null, tint: null, glyph: null };
  const cur = { ...MOODS.idle, m: 0, dim: 1, x: 1, r: CYAN[0], g: CYAN[1], b: CYAN[2] };
  const tilt = { x: 0, y: 0 },
    tiltTo = { x: 0, y: 0 },
    ptr = { x: 0, y: 0, on: 0, to: 0 },
    shock = { x: 0, y: 0, age: 99 };
  let u = null,
    glyphBuf = null,
    loaded = null, // the icon in the glyph buffer
    glyphMix = 0,
    raf = 0,
    last = null,
    lastDraw = -Infinity,
    t = 0,
    phase = 0,
    travel = 0,
    boost = 0,
    form = still ? 1 : 0,
    px = 1,
    aspect = 1,
    maxPt = 32,
    rect = canvas.getBoundingClientRect(),
    first = true,
    frames = 0,
    govFrom = null,
    lite = false;

  const setup = () => {
    try {
      const prog = compile(VERT, FRAG);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const attr = (name, size, stride, offset) => {
        const loc = gl.getAttribLocation(prog, name);
        if (loc < 0) return;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, offset * 4);
      };
      ["a_s0", "a_s1", "a_s2", "a_s3", "a_s4"].forEach((name, i) => attr(name, 3, STRIDE, i * 3));
      attr("a_meta", 2, STRIDE, 15);
      // The icon lives in its own buffer, rewritten when a different one is asked for.
      glyphBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, glyphBuf);
      gl.bufferData(gl.ARRAY_BUFFER, count * 3 * 4, gl.DYNAMIC_DRAW);
      if (loaded) gl.bufferSubData(gl.ARRAY_BUFFER, 0, glyphData(loaded));
      attr("a_g", 3, 3, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE); // additive: overlapping points glow
      gl.clearColor(0, 0, 0, 0);
      u = {};
      for (const n of "t m phase travel energy cam aspect px maxpt shift lift scale dim form sway glyph yaw pitch blur ptron ptr shock rgb".split(" ")) {
        u[n] = gl.getUniformLocation(prog, `u_${n}`);
      }
    } catch (err) {
      console.warn("[scene] WebGL setup failed:", err);
      u = null;
      document.documentElement.classList.add("no-gl");
    }
  };

  const resize = () => {
    px = Math.min(devicePixelRatio || 1, 1.5); // full-screen canvas: keep fill-rate down
    const w = canvas.clientWidth || 1,
      h = canvas.clientHeight || 1;
    canvas.width = Math.round(w * px);
    canvas.height = Math.round(h * px);
    aspect = w / h;
    rect = canvas.getBoundingClientRect();
    // Big additive points are what melt phone GPUs.
    maxPt = Math.min(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1], (small() ? 20 : 34) * px);
    gl.viewport(0, 0, canvas.width, canvas.height);
    measure();
  };

  const goal = () => {
    const mood = director.mood ?? hover.mood ?? "idle";
    const [r, g, b] = hex(hover.tint ?? director.tint) || CYAN;
    return { mood, ...MOODS[mood], ...target(), r, g, b };
  };

  // Swap icons through nothing: dissolve the old one, load the new one, then form it.
  const syncGlyph = (snap) => {
    const want = director.glyph ?? hover.glyph ?? null;
    if (want !== loaded && (snap || glyphMix < 0.03)) {
      if (want) {
        gl.bindBuffer(gl.ARRAY_BUFFER, glyphBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, glyphData(want));
      }
      loaded = want;
    }
    return want === loaded && loaded ? 1 : 0;
  };

  const draw = (mood) => {
    if (!u) return;
    const wide = !small();
    const pulse =
      mood === "speaking"
        ? 0.7 + 0.3 * Math.sin(t * 11)
        : mood === "dance"
          ? 0.3 + 0.7 * Math.abs(Math.sin(t * Math.PI * 2)) ** 6 // 120 bpm
          : mood === "listening" && director.level
            ? 0.35 + Math.min(director.level * 5, 1.3) // the visitor's own voice
            : 1;
    const m = cur.m,
      i = Math.min(Math.floor(m), CAMS.length - 2),
      f = m - i;

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(u.t, t);
    gl.uniform1f(u.m, m);
    gl.uniform1f(u.phase, phase);
    gl.uniform1f(u.travel, travel);
    gl.uniform1f(u.energy, cur.energy * pulse);
    gl.uniform1f(u.cam, cur.cam - Math.min(boost, 12) * 0.04);
    gl.uniform1f(u.aspect, aspect);
    gl.uniform1f(u.px, px);
    gl.uniform1f(u.maxpt, lite ? Math.min(maxPt, 14 * px) : maxPt);
    gl.uniform1f(u.shift, wide ? 0.42 * cur.x : 0);
    gl.uniform1f(u.lift, wide ? 0 : 0.36);
    gl.uniform1f(u.scale, wide ? 1 : 1.25);
    gl.uniform1f(u.dim, cur.dim);
    gl.uniform1f(u.form, form);
    gl.uniform1f(u.sway, Math.sin(t * 0.35) * 0.2);
    gl.uniform1f(u.glyph, glyphMix);
    const orbit = lerp(CAMS[i][2], CAMS[i + 1][2], f) * Math.sin(t * 0.13);
    gl.uniform1f(u.yaw, lerp(CAMS[i][0], CAMS[i + 1][0], f) + orbit + tilt.x * 0.35);
    gl.uniform1f(u.pitch, lerp(CAMS[i][1], CAMS[i + 1][1], f) + tilt.y * 0.2);
    gl.uniform1f(u.blur, lite || still ? 0 : wide ? 0.55 : 0.35);
    gl.uniform1f(u.ptron, ptr.on);
    gl.uniform2f(u.ptr, ptr.x, ptr.y);
    gl.uniform3f(u.shock, shock.x, shock.y, shock.age);
    gl.uniform3f(u.rgb, cur.r, cur.g, cur.b);
    gl.drawArrays(gl.POINTS, 0, count);
  };

  // A rough frame-rate check over two seconds: if the GPU can't keep up, drop the extras.
  const govern = (ts) => {
    if (govFrom === -1) return;
    govFrom ??= ts + 1000; // skip the first second: shader compile, fonts
    if (ts < govFrom) return;
    frames++;
    if (ts - govFrom < 2000) return;
    lite = frames < 70;
    if (lite) console.info("[scene] slow GPU: depth of field off, smaller points");
    govFrom = -1;
  };

  const frame = (ts) => {
    raf = requestAnimationFrame(frame);
    govern(ts);
    if (ts - lastDraw < FRAME_MIN_MS) return;
    lastDraw = ts;
    const dt = last == null ? 0 : Math.min((ts - last) / 1000, 0.1);
    last = ts;
    const k = 1 - Math.exp(-dt * 2.5);
    const to = goal();
    if (first) Object.assign(cur, target()); // a page opened mid-way starts on its shape
    first = false;
    for (const key in cur) cur[key] = lerp(cur[key], to[key], key === "m" ? 1 - Math.exp(-dt * 5) : k);
    glyphMix = lerp(glyphMix, syncGlyph(false), 1 - Math.exp(-dt * 3.5));
    tilt.x = lerp(tilt.x, tiltTo.x, k * 1.6);
    tilt.y = lerp(tilt.y, tiltTo.y, k * 1.6);
    ptr.on = lerp(ptr.on, ptr.to, k * 2);
    ptr.to *= Math.exp(-dt * 1.5); // the cloud parts as the mouse moves, then settles back
    shock.age += dt;
    boost *= Math.exp(-dt * 3);
    form = Math.min(1, form + dt / 2.4);
    t += dt * cur.time;
    phase += dt * cur.spin;
    travel += dt * (cur.warp + boost * cur.time);
    draw(to.mood);
  };

  // Reduced motion: no loop; one frame on the right shape whenever something changes.
  const drawStill = () => {
    const to = goal();
    for (const key in cur) cur[key] = to[key];
    glyphMix = syncGlyph(true);
    draw(to.mood);
  };

  const start = () => {
    cancelAnimationFrame(raf);
    last = null;
    if (govFrom !== -1) {
      govFrom = null; // a hidden tab doesn't count against the GPU
      frames = 0;
    }
    if (still) drawStill();
    else if (!document.hidden) raf = requestAnimationFrame(frame);
  };

  // Tilt with the phone (relative to how it's held) or the mouse.
  let base = null;
  const onOrient = (e) => {
    if (e.beta == null || e.gamma == null) return;
    if (!base) base = { b: e.beta, g: e.gamma };
    base.b = lerp(base.b, e.beta, 0.01);
    base.g = lerp(base.g, e.gamma, 0.01);
    tiltTo.x = clamp1((e.gamma - base.g) / 25);
    tiltTo.y = clamp1((e.beta - base.b) / 25);
  };
  const ndc = (e) => [((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2];
  const onPointer = (e) => {
    if (e.pointerType !== "mouse") return;
    tiltTo.x = (e.clientX / innerWidth) * 2 - 1;
    tiltTo.y = (e.clientY / innerHeight) * 2 - 1;
    [ptr.x, ptr.y] = ndc(e);
    ptr.to = 1;
  };
  let lastY = scrollY;
  const onScroll = () => {
    boost = Math.min(boost + Math.abs(scrollY - lastY) * 0.02, 12);
    lastY = scrollY;
    if (still) drawStill();
  };
  // Hover: [data-mood] leans in to listen or pulses, [data-tint] recolours, [data-glyph] draws.
  const onHover = (e) => {
    const out = e.type === "pointerout" || e.type === "focusout";
    const el = out ? e.relatedTarget : e.target;
    for (const key of ["mood", "tint", "glyph"]) hover[key] = el?.closest?.(`[data-${key}]`)?.dataset[key] ?? null;
  };

  setup();
  resize();
  director.poke = () => still && drawStill();
  new ResizeObserver(() => {
    resize();
    if (still) drawStill();
  }).observe(canvas);
  new ResizeObserver(measure).observe(document.body); // fonts and images move the sections
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault(); // lets the context come back
    cancelAnimationFrame(raf);
    u = null;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    setup();
    resize();
    start();
  });
  document.addEventListener("visibilitychange", start);
  addEventListener("scroll", onScroll, { passive: true });
  if (!still) {
    addEventListener("deviceorientation", onOrient);
    addEventListener("pointermove", onPointer, { passive: true });
    document.documentElement.addEventListener("pointerleave", () => (ptr.to = 0));
    addEventListener("click", (e) => {
      if (!e.detail) return; // keyboard "clicks" have no place on screen
      [shock.x, shock.y] = ndc(e);
      shock.age = 0;
    });
    for (const type of ["pointerover", "pointerout", "focusin", "focusout"]) document.addEventListener(type, onHover);
  }
  start();
}

/* ---------- cards and the home screenshot tilt towards the pointer ---------- */

if (!still) {
  let held = null;
  const release = () => {
    held?.style.removeProperty("--px");
    held?.style.removeProperty("--py");
    held = null;
  };
  addEventListener(
    "pointermove",
    (e) => {
      const el = e.pointerType === "mouse" ? e.target.closest?.("#device, .grid article") : null;
      if (el !== held) release();
      if (!el) return;
      held = el;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--px", ((e.clientX - r.left) / r.width - 0.5).toFixed(3));
      el.style.setProperty("--py", ((e.clientY - r.top) / r.height - 0.5).toFixed(3));
    },
    { passive: true },
  );
  document.documentElement.addEventListener("pointerleave", release);
}
