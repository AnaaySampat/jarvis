/* Depth.jsx — the "3D" home background (Customize ▸ Background ▸ 3D): a sphere of points
   ringed by HUD arcs, with dust streaming towards you, in raw WebGL (no library). It
   follows JARVIS's status the way the Reactor does (the sphere comes closer and ripples
   while listening, everything speeds up while thinking), tilts with the phone (the mouse
   on a desktop), and the dust rushes at you while anything scrolls. No WebGL → nothing
   is drawn and the theme's CSS background shows on its own. */

import { useEffect, useRef } from "react";
import { isMobileViewport } from "../utils/isMobileViewport";
import { compile, mountGL } from "./gl";

const MOODS = {
  idle: { spin: 0.25, energy: 0.15, cam: 5.0, warp: 0.6 },
  listening: { spin: 0.5, energy: 1.0, cam: 3.9, warp: 1.2 },
  thinking: { spin: 0.9, energy: 0.5, cam: 4.4, warp: 3.0 },
  working: { spin: 0.7, energy: 0.4, cam: 4.6, warp: 2.2 },
  speaking: { spin: 0.45, energy: 0.8, cam: 4.2, warp: 1.0 },
};
// Same 30 fps phone cap as the Reactor; the motion is integrated over real time.
const FRAME_MIN_MS = isMobileViewport() ? 1000 / 30 : 0;
const DUST_DEPTH = 24;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

const VERT = `
attribute vec3 a_pos;
attribute vec2 a_meta;   // x: 0 core, 1 ring, 2 dust; y: 0..1
uniform float u_t, u_phase, u_travel, u_energy, u_cam, u_aspect, u_lift, u_px;
uniform vec2 u_tilt;
varying float v_a;
varying float v_kind;
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
void main() {
  vec3 p = a_pos;
  float kind = a_meta.x, a = 0.8, size = 2.4;
  if (kind < 0.5) {
    float w = sin(dot(p, vec3(3.1, 2.3, 4.7)) * 2.0 + u_t * 3.0);
    p *= 1.0 + u_energy * 0.07 * w;
    p.xz = rot(u_phase) * p.xz;
    p.yz = rot(0.35) * p.yz;
    a = 0.6 + 0.4 * u_energy * w;
  } else if (kind < 1.5) {
    float i = a_pos.z;
    float ang = a_pos.y + u_phase * (1.4 + 0.5 * i) * (mod(i, 2.0) < 0.5 ? 1.0 : -1.0);
    p = vec3(cos(ang), 0.0, sin(ang)) * a_pos.x;
    p.yz = rot(0.5 + i * 0.45) * p.yz;
    p.xy = rot(i * 0.9) * p.xy;
    a = 0.55;
    size = 2.0;
  } else {
    p.z = mod(a_pos.z + u_travel, ${DUST_DEPTH.toFixed(1)}) + u_cam - ${(DUST_DEPTH + 0.2).toFixed(1)};
    a = 0.5 * smoothstep(0.0, 6.0, p.z - u_cam + ${(DUST_DEPTH + 0.2).toFixed(1)})
            * smoothstep(0.2, 1.5, u_cam - p.z);
    size = 1.6;
  }
  p.xz = rot(u_tilt.x * 0.3) * p.xz;
  p.yz = rot(u_tilt.y * 0.22) * p.yz;
  if (kind < 1.5) a *= 0.35 + 0.65 * smoothstep(-1.6, 1.6, p.z);  // the far side is dimmer
  float z = u_cam - p.z;
  if (z < 0.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_a = 0.0; return; }
  float f = 2.1 * min(u_aspect, 1.0);   // portrait: the width sets the scale
  gl_Position = vec4(p.x * f / u_aspect, p.y * f + u_lift * z, 0.0, z);
  gl_PointSize = min(size * u_px * 4.5 / z, 28.0);
  v_a = a;
  v_kind = kind;
}`;

const FRAG = `
precision mediump float;
uniform vec3 u_rgb;
varying float v_a;
varying float v_kind;
void main() {
  float a = smoothstep(0.5, 0.1, length(gl_PointCoord - 0.5)) * v_a;
  vec3 c = v_kind > 1.5 ? mix(u_rgb, vec3(1.0), 0.6) : u_rgb;
  gl_FragColor = vec4(c * a, a);
}`;

/** [x, y, z, kind, seed] per point: the core, three segmented rings, the dust. */
function makePoints() {
  const out = [];
  const N = 1600;
  for (let i = 0; i < N; i++) {
    const y = 1 - ((i + 0.5) / N) * 2,
      r = Math.sqrt(1 - y * y),
      phi = i * 2.399963;
    out.push(Math.cos(phi) * r, y, Math.sin(phi) * r, 0, i / N);
  }
  for (let ring = 0; ring < 3; ring++) {
    const M = 240,
      segs = 5 + ring * 2;
    for (let j = 0; j < M; j++) {
      if ((((j / M) * segs + ring * 0.3) % 1) > 0.62) continue; // gaps, like the HUD arcs
      out.push(1.45 + ring * 0.32, (j / M) * Math.PI * 2, ring, 1, j / M);
    }
  }
  for (let k = 0; k < 450; k++) {
    out.push((Math.random() * 2 - 1) * 7, (Math.random() * 2 - 1) * 7, Math.random() * DUST_DEPTH, 2, Math.random());
  }
  return new Float32Array(out);
}

export default function Depth({ status = "idle", rgb = [0, 229, 255], lift = 0, paused = false }) {
  const host = useRef(null);
  const live = useRef({ status, rgb, lift, paused });
  const restart = useRef(null);
  useEffect(() => {
    live.current = { status, rgb, lift, paused };
  }, [status, rgb, lift, paused]);
  useEffect(() => restart.current?.(), [paused]);

  useEffect(() => {
    const mounted = mountGL(host.current, "home-bg-3d-gl");
    if (!mounted) return undefined;
    const { canvas, gl } = mounted;
    const points = makePoints();
    const count = points.length / 5;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const cur = { ...MOODS.idle };
    const tilt = { x: 0, y: 0 },
      tiltTo = { x: 0, y: 0 };
    let state = null,
      raf = 0,
      last = null,
      lastDraw = -Infinity,
      t = 0,
      phase = 0,
      travel = 0,
      boost = 0,
      px = 1,
      aspect = 1;

    function setup() {
      try {
        const prog = compile(gl, VERT, FRAG);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        gl.useProgram(prog);
        const aPos = gl.getAttribLocation(prog, "a_pos"),
          aMeta = gl.getAttribLocation(prog, "a_meta");
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 20, 0);
        gl.enableVertexAttribArray(aMeta);
        gl.vertexAttribPointer(aMeta, 2, gl.FLOAT, false, 20, 12);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE); // additive: overlapping points glow
        gl.clearColor(0, 0, 0, 0);
        const u = {};
        for (const n of ["t", "phase", "travel", "energy", "cam", "aspect", "lift", "px", "tilt", "rgb"]) {
          u[n] = gl.getUniformLocation(prog, `u_${n}`);
        }
        return { u };
      } catch (err) {
        console.warn("[depth] WebGL setup failed:", err);
        return null;
      }
    }

    function resize() {
      px = Math.min(window.devicePixelRatio || 1, 1.5); // full-screen canvas: keep fill-rate down
      const w = canvas.clientWidth || 1,
        h = canvas.clientHeight || 1;
      canvas.width = Math.round(w * px);
      canvas.height = Math.round(h * px);
      aspect = w / h;
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

    function draw() {
      if (!state) return;
      const { u } = state;
      const { rgb: c, lift: l } = live.current;
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(u.t, t);
      gl.uniform1f(u.phase, phase);
      gl.uniform1f(u.travel, travel);
      gl.uniform1f(u.energy, cur.energy);
      gl.uniform1f(u.cam, cur.cam - Math.min(boost, 12) * 0.04);
      gl.uniform1f(u.aspect, aspect);
      gl.uniform1f(u.lift, l);
      gl.uniform1f(u.px, px);
      gl.uniform2f(u.tilt, tilt.x, tilt.y);
      gl.uniform3f(u.rgb, c[0] / 255, c[1] / 255, c[2] / 255);
      gl.drawArrays(gl.POINTS, 0, count);
    }

    function frame(ts) {
      raf = requestAnimationFrame(frame);
      if (ts - lastDraw < FRAME_MIN_MS) return;
      lastDraw = ts;
      const dt = last == null ? 0 : Math.min((ts - last) / 1000, 0.1);
      last = ts;
      const k = 1 - Math.exp(-dt * 2.5);
      const to = MOODS[live.current.status] || MOODS.idle;
      for (const key in cur) cur[key] = lerp(cur[key], to[key], k);
      tilt.x = lerp(tilt.x, tiltTo.x, k * 1.6);
      tilt.y = lerp(tilt.y, tiltTo.y, k * 1.6);
      boost *= Math.exp(-dt * 3);
      t += dt;
      phase += dt * cur.spin;
      travel += dt * (cur.warp + boost);
      draw();
    }

    function start() {
      cancelAnimationFrame(raf);
      last = null;
      if (still) draw();
      else if (!document.hidden && !live.current.paused) raf = requestAnimationFrame(frame);
    }
    restart.current = start;

    // Tilt: relative to however the phone is being held (the baseline drifts after it).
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
      tiltTo.x = (e.clientX / window.innerWidth) * 2 - 1;
      tiltTo.y = (e.clientY / window.innerHeight) * 2 - 1;
    };
    // Any scroll (scroll events don't bubble, so listen in the capture phase).
    let lastEl = null,
      lastTop = 0;
    const onScroll = (e) => {
      const el = e.target === document ? document.scrollingElement : e.target;
      const top = el?.scrollTop ?? 0;
      if (el === lastEl) boost = Math.min(boost + Math.abs(top - lastTop) * 0.02, 12);
      lastEl = el;
      lastTop = top;
    };
    const onVis = () => start();
    const onLost = (e) => {
      e.preventDefault(); // lets the context come back (Android drops it in the background)
      cancelAnimationFrame(raf);
      state = null;
    };
    const onRestored = () => {
      state = setup();
      resize();
      start();
    };

    state = setup();
    resize();
    const ro = new ResizeObserver(() => {
      resize();
      if (still) draw();
    });
    ro.observe(canvas);
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    document.addEventListener("visibilitychange", onVis);
    if (!still) {
      window.addEventListener("deviceorientation", onOrient);
      window.addEventListener("pointermove", onPointer, { passive: true });
      document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    }
    start();

    return () => {
      restart.current = null;
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("deviceorientation", onOrient);
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("scroll", onScroll, { capture: true });
      mounted.dispose();
    };
  }, []);

  return <div ref={host} className="home-bg-3d" aria-hidden="true" />;
}
