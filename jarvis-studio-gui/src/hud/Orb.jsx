/* Orb.jsx — JARVIS's presence: the talk button on the phone bar, the centre of the
   desktop home, and setup's first screen. A glass sphere lit from the top left with
   energy turning inside it, drawn by one WebGL fragment shader in the accent colour.
   It flows faster and brighter while listening or thinking and pulses while speaking.
   Without WebGL the CSS ball underneath (home.css) shows instead; the listening
   ripples and the thinking arc are CSS either way. */

import { useEffect, useRef } from "react";
import { isMobileViewport } from "../utils/isMobileViewport";
import { compile, mountGL } from "./gl";

const MOODS = {
  idle: { flow: 0.35, energy: 0.25 },
  listening: { flow: 0.9, energy: 1.0 },
  thinking: { flow: 1.6, energy: 0.75 },
  working: { flow: 1.1, energy: 0.6 },
  speaking: { flow: 0.8, energy: 0.9 },
};
const FRAME_MIN_MS = isMobileViewport() ? 1000 / 30 : 0;
const lerp = (a, b, t) => a + (b - a) * t;

const VERT = `attribute vec2 a_p; void main() { gl_Position = vec4(a_p, 0.0, 1.0); }`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res;
uniform float u_t, u_energy, u_pulse;
uniform vec3 u_c;
float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x),
                 mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
                 mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.02 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return v;
}
void main() {
  vec2 p = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
  float r = length(p);
  float inside = 1.0 - smoothstep(1.0 - 3.0 / u_res.x, 1.0, r);
  if (inside <= 0.0) { gl_FragColor = vec4(0.0); return; }
  vec3 n = vec3(p, sqrt(max(0.0, 1.0 - r * r)));   // the sphere's surface normal
  vec3 q = n;
  float a = u_t * 0.25;
  q.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * q.xz;
  float w = fbm(q * 1.8 + vec3(0.0, u_t * 0.5, 0.0));
  float e = fbm(q * 2.6 + w * 2.2 - vec3(u_t * 0.35));  // warped by w: it swirls
  float vein = pow(1.0 - abs(e * 2.0 - 1.0), 7.0);           // thin bright ridges where e = 0.5
  vec3 col = u_c * (0.10 + 0.45 * pow(n.z, 3.0));             // deep glass, lit from inside
  col += u_c * smoothstep(0.35, 0.8, w) * 0.25;               // soft clouds
  col += mix(u_c, vec3(1.0), 0.55) * vein * (0.55 + 0.9 * u_energy);
  col *= 0.35 + 0.65 * n.z;                                    // darker towards the edge
  col += u_c * pow(1.0 - n.z, 3.0) * (0.9 + 0.6 * u_energy);   // rim light
  col *= 1.0 + 0.35 * u_pulse;
  vec3 l = normalize(vec3(-0.45, 0.55, 0.7));
  col += vec3(1.0) * pow(max(dot(n, normalize(l + vec3(0.0, 0.0, 1.0))), 0.0), 80.0) * 0.9;  // glint
  col += vec3(0.08) * smoothstep(0.2, 1.0, dot(n, l));          // sheen
  gl_FragColor = vec4(col * inside, inside);
}`;

export default function Orb({ status = "idle", label, onClick, rgb = [0, 229, 255], paused = false }) {
  const ball = useRef(null);
  const live = useRef({ status, rgb, paused });
  const restart = useRef(null);
  useEffect(() => {
    live.current = { status, rgb, paused };
  }, [status, rgb, paused]);
  useEffect(() => restart.current?.(), [paused]);

  useEffect(() => {
    const mounted = mountGL(ball.current, "orb-gl");
    if (!mounted) return undefined;
    const { canvas, gl } = mounted;
    const host = ball.current; // React never rewrites this span's class, unlike the button's
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const cur = { ...MOODS.idle };
    let u = null,
      raf = 0,
      last = null,
      lastDraw = -Infinity,
      flow = Math.random() * 40, // each orb starts somewhere else in the pattern
      clock = 0;

    function setup() {
      try {
        const prog = compile(gl, VERT, FRAG);
        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        const aP = gl.getAttribLocation(prog, "a_p");
        gl.enableVertexAttribArray(aP);
        gl.vertexAttribPointer(aP, 2, gl.FLOAT, false, 0, 0);
        u = {};
        for (const n of ["res", "t", "energy", "pulse", "c"]) u[n] = gl.getUniformLocation(prog, `u_${n}`);
        host.classList.add("orb-ball--gl");
      } catch (err) {
        console.warn("[orb] WebGL setup failed:", err);
        u = null;
      }
    }

    function resize() {
      const px = Math.min(window.devicePixelRatio || 1, 3);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * px));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * px));
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

    function draw() {
      if (!u) return;
      const { status: s, rgb: c } = live.current;
      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform1f(u.t, flow);
      gl.uniform1f(u.energy, cur.energy);
      gl.uniform1f(u.pulse, s === "speaking" ? 0.5 + 0.5 * Math.sin(clock * 11) : 0);
      gl.uniform3f(u.c, c[0] / 255, c[1] / 255, c[2] / 255);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function frame(ts) {
      raf = requestAnimationFrame(frame);
      if (ts - lastDraw < FRAME_MIN_MS) return;
      lastDraw = ts;
      const dt = last == null ? 0 : Math.min((ts - last) / 1000, 0.1);
      last = ts;
      const k = 1 - Math.exp(-dt * 4);
      const to = MOODS[live.current.status] || MOODS.idle;
      cur.flow = lerp(cur.flow, to.flow, k);
      cur.energy = lerp(cur.energy, to.energy, k);
      flow += dt * cur.flow;
      clock += dt;
      draw();
    }

    function start() {
      cancelAnimationFrame(raf);
      last = null;
      if (still) draw();
      else if (!document.hidden && !live.current.paused) raf = requestAnimationFrame(frame);
    }
    restart.current = start;

    const onVis = () => start();
    const onLost = (e) => {
      e.preventDefault(); // lets the context come back (Android drops it in the background)
      cancelAnimationFrame(raf);
      u = null;
      host.classList.remove("orb-ball--gl");
    };
    const onRestored = () => {
      setup();
      resize();
      start();
    };

    setup();
    resize();
    const ro = new ResizeObserver(() => {
      resize();
      draw();
    });
    ro.observe(canvas);
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    document.addEventListener("visibilitychange", onVis);
    start();

    return () => {
      restart.current = null;
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      document.removeEventListener("visibilitychange", onVis);
      host.classList.remove("orb-ball--gl");
      mounted.dispose();
    };
  }, []);

  return (
    <button
      type="button"
      className={`orb orb--${status}`}
      onClick={onClick}
      aria-label={label}
      title={label}
    >
      <span className="orb-halo" aria-hidden />
      <span className="orb-ripple" aria-hidden />
      <span className="orb-ripple orb-ripple--2" aria-hidden />
      <span className="orb-arc" aria-hidden />
      <span className="orb-ball" ref={ball} aria-hidden>
        <span className="orb-swirl">
          <span className="orb-blob orb-blob--a" />
          <span className="orb-blob orb-blob--b" />
          <span className="orb-blob orb-blob--c" />
        </span>
        <span className="orb-shine" />
      </span>
    </button>
  );
}
