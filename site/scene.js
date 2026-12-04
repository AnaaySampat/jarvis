/* scene.js — the particle world behind the page, in raw WebGL like the app's own
   src/hud/Depth.jsx. One cloud of points is JARVIS's home-screen sphere (the same
   Fibonacci sphere and segmented rings), and it re-forms into a phone, a monitor and a TV
   as each [data-shape] section reaches the middle of the screen, then back. Scrolling stays
   native; the scroll position only picks the shape. No WebGL → html.no-gl, and the CSS
   glow behind the canvas shows instead. */

const canvas = document.getElementById("scene");
let gl = null;
try {
  gl = canvas.getContext("webgl", { antialias: false, alpha: true, premultipliedAlpha: true });
} catch {
  gl = null;
}

const RGB = [0, 229, 255];
const MOODS = {
  idle: { spin: 0.25, energy: 0.15, cam: 5.0, warp: 0.6 },
  listening: { spin: 0.5, energy: 1.0, cam: 4.1, warp: 1.4 },
  speaking: { spin: 0.4, energy: 0.8, cam: 4.6, warp: 1.0 },
};
const small = () => innerWidth < 900;
const N = small() ? 2600 : 4200; // points per shape
const DUST = small() ? 260 : 450;
const DUST_DEPTH = 24;
const FRAME_MIN_MS = small() ? 1000 / 30 : 0;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

/* ---------- shapes: N points each, sampled evenly along outlines ---------- */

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
  // Shuffled, so each point flies to a random spot of the next shape.
  for (let i = out.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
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

function arc(cx, cy, r, z, a0 = 0, a1 = Math.PI * 2) {
  const pts = [];
  for (let k = 0; k <= 48; k++) {
    const a = a0 + ((a1 - a0) * k) / 48;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, z]);
  }
  return pts;
}

const line = (x0, y0, x1, y1, z) => [
  [x0, y0, z],
  [x1, y1, z],
];

function sphere() {
  const out = [];
  for (let i = 0; i < N; i++) {
    const y = 1 - ((i + 0.5) / N) * 2,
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
      [
        [-0.12, y + 0.26, z],
        [-0.12, y - 0.1, z],
        [0.2, y + 0.08, z],
        [-0.12, y + 0.26, z],
      ],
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

/** Per vertex: 4 shapes × xyz, a random direction (flight path), kind + seed. */
const STRIDE = 17;
function makeVertices() {
  const S = [sphere(), phone(), monitor(), tv()];
  const out = [];
  const randDir = () => {
    const u = Math.random() * 2 - 1,
      a = Math.random() * Math.PI * 2,
      r = Math.sqrt(1 - u * u);
    return [Math.cos(a) * r, u, Math.sin(a) * r];
  };
  for (let i = 0; i < N; i++) {
    out.push(...S[0][i], ...S[1][i], ...S[2][i], ...S[3][i], ...randDir(), 0, Math.random());
  }
  // Rings: radius, angle, ring index in the first slot, as in Depth.jsx.
  for (let ring = 0; ring < 3; ring++) {
    const M = 240,
      segs = 5 + ring * 2;
    for (let j = 0; j < M; j++) {
      if (((j / M) * segs + ring * 0.3) % 1 > 0.62) continue; // gaps, like the HUD arcs
      out.push(1.45 + ring * 0.32, (j / M) * Math.PI * 2, ring, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...randDir(), 1, j / M);
    }
  }
  for (let k = 0; k < DUST; k++) {
    out.push(
      (Math.random() * 2 - 1) * 7,
      (Math.random() * 2 - 1) * 7,
      Math.random() * DUST_DEPTH,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      2,
      Math.random(),
    );
  }
  return new Float32Array(out);
}

/* ---------- shaders ---------- */

const VERT = `
attribute vec3 a_s0, a_s1, a_s2, a_s3, a_dir;
attribute vec2 a_meta;   // x: 0 body, 1 ring, 2 dust; y: seed 0..1
uniform float u_t, u_m, u_phase, u_travel, u_energy, u_cam, u_aspect, u_px;
uniform float u_shift, u_lift, u_scale, u_dim, u_form, u_sway;
uniform vec2 u_tilt;
varying float v_a, v_kind;
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec3 pick(float i, vec3 sph) {
  if (i < 0.5) return sph;
  if (i < 1.5) return a_s1;
  if (i < 2.5) return a_s2;
  if (i < 3.5) return a_s3;
  return sph;
}
void main() {
  float kind = a_meta.x, seed = a_meta.y;
  float i0 = floor(u_m), f = u_m - i0;
  float gs = smoothstep(0.0, 1.0, f);
  float sphW = (i0 < 0.5 ? 1.0 - gs : 0.0) + (i0 > 2.5 ? gs : 0.0) + (i0 > 3.5 ? 1.0 : 0.0);
  vec3 p;
  float a = 0.8, size = 2.2;
  if (kind < 0.5) {
    vec3 sph = a_s0;
    float w = sin(dot(sph, vec3(3.1, 2.3, 4.7)) * 2.0 + u_t * 3.0);
    sph *= 1.0 + u_energy * 0.07 * w;
    sph.xz = rot(u_phase) * sph.xz;
    sph.yz = rot(0.35) * sph.yz;
    float g = smoothstep(0.0, 1.0, clamp(f * 1.6 - seed * 0.6, 0.0, 1.0));
    p = mix(pick(i0, sph), pick(i0 + 1.0, sph), g);
    p += a_dir * sin(g * 3.14159) * 0.9;                  // they fly out between shapes
    float form = smoothstep(0.0, 1.0, clamp(u_form * 1.6 - seed * 0.6, 0.0, 1.0));
    p = mix(a_dir * (3.0 + seed * 5.0), p, form);         // and in from the dust on load
    a = (0.8 + 0.45 * sphW * u_energy * w) * u_dim;
  } else if (kind < 1.5) {
    float i = a_s0.z;
    float ang = a_s0.y + u_phase * (1.4 + 0.5 * i) * (mod(i, 2.0) < 0.5 ? 1.0 : -1.0);
    p = vec3(cos(ang), 0.0, sin(ang)) * a_s0.x * (1.0 + (1.0 - sphW) * 0.9);
    p.yz = rot(0.5 + i * 0.45) * p.yz;
    p.xy = rot(i * 0.9) * p.xy;
    a = 0.75 * sphW * u_form * u_dim;
    size = 2.0;
  } else {
    p = a_s0;
    p.z = mod(a_s0.z + u_travel, ${DUST_DEPTH.toFixed(1)}) + u_cam - ${(DUST_DEPTH + 0.2).toFixed(1)};
    a = 0.5 * smoothstep(0.0, 6.0, p.z - u_cam + ${(DUST_DEPTH + 0.2).toFixed(1)})
            * smoothstep(0.2, 1.5, u_cam - p.z) * (0.6 + 0.4 * u_dim);
    size = 1.6;
  }
  if (kind < 1.5) {
    p.xz = rot(u_sway * (1.0 - sphW) + u_tilt.x * 0.35) * p.xz;
    p.yz = rot(u_tilt.y * 0.25) * p.yz;
    a *= 0.35 + 0.65 * smoothstep(-1.6, 1.6, p.z);       // the far side is dimmer
  } else {
    p.xz = rot(u_tilt.x * 0.3) * p.xz;
    p.yz = rot(u_tilt.y * 0.22) * p.yz;
  }
  float z = u_cam - p.z;
  if (z < 0.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_a = 0.0; v_kind = kind; return; }
  float fs = 2.1 * min(u_aspect, 1.0);   // portrait: the width sets the scale
  float sh = kind < 1.5 ? 1.0 : 0.0;     // the dust fills the screen; the rest sits beside the text
  fs *= mix(1.0, u_scale, sh);
  gl_Position = vec4(p.x * fs / u_aspect + u_shift * sh * z, p.y * fs + u_lift * sh * z, 0.0, z);
  gl_PointSize = min(size * u_px * 4.5 / z, 28.0);
  v_a = a;
  v_kind = kind;
}`;

const FRAG = `
precision mediump float;
uniform vec3 u_rgb;
varying float v_a, v_kind;
void main() {
  float a = smoothstep(0.5, 0.1, length(gl_PointCoord - 0.5)) * v_a;
  vec3 c = v_kind > 1.5 ? mix(u_rgb, vec3(1.0), 0.6) : mix(u_rgb, vec3(1.0), 0.12);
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
    return { y: r.top + scrollY + Math.min(r.height, innerHeight) / 2, m: +el.dataset.shape, dim: +(el.dataset.dim ?? 1) };
  });
}
// A section's shape is whole once the section fills the screen (or, if it's shorter, once
// it's centred); between two, the morph runs through the middle 60%.
const ease = (t) => {
  t = Math.min(1, Math.max(0, (t - 0.2) / 0.6));
  return t * t * (3 - 2 * t);
};
function target() {
  if (!anchors.length) return { m: 0, dim: 1 };
  const y = scrollY + innerHeight / 2;
  let a = anchors[0],
    b = a;
  for (const next of anchors) {
    b = next;
    if (y <= next.y) break;
    a = next;
  }
  const t = b.y > a.y ? ease((y - a.y) / (b.y - a.y)) : 0;
  return { m: lerp(a.m, b.m, t), dim: lerp(a.dim, b.dim, t) };
}

/* ---------- the loop ---------- */

if (!gl) {
  document.documentElement.classList.add("no-gl");
} else {
  const verts = makeVertices();
  const count = verts.length / STRIDE;
  const cur = { ...MOODS.idle, m: 0, dim: 1 };
  const tilt = { x: 0, y: 0 },
    tiltTo = { x: 0, y: 0 };
  let mood = "idle",
    u = null,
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
    first = true;

  const setup = () => {
    try {
      const prog = compile(VERT, FRAG);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const attr = (name, size, offset) => {
        const loc = gl.getAttribLocation(prog, name);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
      };
      attr("a_s0", 3, 0);
      attr("a_s1", 3, 3);
      attr("a_s2", 3, 6);
      attr("a_s3", 3, 9);
      attr("a_dir", 3, 12);
      attr("a_meta", 2, 15);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE); // additive: overlapping points glow
      gl.clearColor(0, 0, 0, 0);
      u = {};
      for (const n of "t m phase travel energy cam aspect px shift lift scale dim form sway tilt rgb".split(" ")) {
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
    gl.viewport(0, 0, canvas.width, canvas.height);
    measure();
  };

  const draw = () => {
    if (!u) return;
    const wide = !small();
    const energy = mood === "speaking" ? cur.energy * (0.7 + 0.3 * Math.sin(t * 11)) : cur.energy;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(u.t, t);
    gl.uniform1f(u.m, cur.m);
    gl.uniform1f(u.phase, phase);
    gl.uniform1f(u.travel, travel);
    gl.uniform1f(u.energy, energy);
    gl.uniform1f(u.cam, cur.cam - Math.min(boost, 12) * 0.04);
    gl.uniform1f(u.aspect, aspect);
    gl.uniform1f(u.px, px);
    gl.uniform1f(u.shift, wide ? 0.42 : 0);
    gl.uniform1f(u.lift, wide ? 0 : 0.36);
    gl.uniform1f(u.scale, wide ? 1 : 1.25);
    gl.uniform1f(u.dim, cur.dim);
    gl.uniform1f(u.form, form);
    gl.uniform1f(u.sway, Math.sin(t * 0.35) * 0.32);
    gl.uniform2f(u.tilt, tilt.x, tilt.y);
    gl.uniform3f(u.rgb, RGB[0] / 255, RGB[1] / 255, RGB[2] / 255);
    gl.drawArrays(gl.POINTS, 0, count);
  };

  const frame = (ts) => {
    raf = requestAnimationFrame(frame);
    if (ts - lastDraw < FRAME_MIN_MS) return;
    lastDraw = ts;
    const dt = last == null ? 0 : Math.min((ts - last) / 1000, 0.1);
    last = ts;
    const k = 1 - Math.exp(-dt * 2.5);
    const to = { ...MOODS[mood], ...target() };
    if (first) Object.assign(cur, target()); // a page opened mid-way starts on its shape
    first = false;
    for (const key in cur) cur[key] = lerp(cur[key], to[key], key === "m" ? 1 - Math.exp(-dt * 5) : k);
    tilt.x = lerp(tilt.x, tiltTo.x, k * 1.6);
    tilt.y = lerp(tilt.y, tiltTo.y, k * 1.6);
    boost *= Math.exp(-dt * 3);
    form = Math.min(1, form + dt / 2.4);
    t += dt;
    phase += dt * cur.spin;
    travel += dt * (cur.warp + boost);
    draw();
  };

  // Reduced motion: no loop; one frame on the right shape whenever the page moves.
  const drawStill = () => {
    Object.assign(cur, target());
    draw();
  };

  const start = () => {
    cancelAnimationFrame(raf);
    last = null;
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
  const onPointer = (e) => {
    if (e.pointerType !== "mouse") return;
    tiltTo.x = (e.clientX / innerWidth) * 2 - 1;
    tiltTo.y = (e.clientY / innerHeight) * 2 - 1;
  };
  let lastY = scrollY;
  const onScroll = () => {
    boost = Math.min(boost + Math.abs(scrollY - lastY) * 0.02, 12);
    lastY = scrollY;
    if (still) drawStill();
  };
  // [data-mood] elements: the sphere leans in to listen, or pulses as if speaking.
  const setMood = (e) => {
    const el = e.target.closest?.("[data-mood]");
    mood = el && e.type !== "pointerout" && e.type !== "focusout" ? el.dataset.mood : "idle";
  };

  setup();
  resize();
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
    for (const type of ["pointerover", "pointerout", "focusin", "focusout"]) document.addEventListener(type, setMood);
  }
  start();
}

/* ---------- the home screenshot tilts towards the pointer ---------- */

const device = document.getElementById("device");
if (device && !still) {
  device.addEventListener("pointermove", (e) => {
    const r = device.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5,
      y = (e.clientY - r.top) / r.height - 0.5;
    device.style.setProperty("--ry", `${-14 + x * 16}deg`);
    device.style.setProperty("--rx", `${4 - y * 10}deg`);
  });
  device.addEventListener("pointerleave", () => {
    device.style.removeProperty("--ry");
    device.style.removeProperty("--rx");
  });
}
