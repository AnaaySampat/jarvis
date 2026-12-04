/* stage.js — the set at the top of the page: a phone, a PC and a TV standing in one room,
   drawn with WebGL (set.js) and screens painted in 2D (screens.js). As you scroll, the
   camera moves to the device a chapter is about, and that device runs a recreated demo of
   JARVIS doing the job, one step at a time, in step with the log printed beside it. The set
   is decorative (aria-hidden); the logs tell the same story in text. */

import { createSet } from "./set.js";
import { makeScreens } from "./screens.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const html = document.documentElement;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
html.classList.add("js");

const stageEl = $(".stage");
const canvas = $(".set");
const shots = $$("[data-cam]");

let set = null;
try {
  set = createSet(canvas);
} catch (e) {
  console.warn("[set]", e);
}
if (!set) html.classList.add("noset"); // no WebGL2: the page reads fine without the set
const screens = makeScreens(still);

// Per shot: the camera's target x, y, z; its distance; yaw and pitch (deg); where the
// target sits on screen (fractions of width, height); then where the phone stands (x, z,
// turn): it walks over to the PC and the TV for their chapters. Wide screens keep the
// left side for the text.
export const CAMS = {
  wide: {
    hero: [60, 0, -780, 2750, -12, -10, 0.735, 0.5, 0, 0, 0],
    phone: [-40, 30, -60, 1900, -26, -8, 0.7, 0.5, 0, 0, 0],
    pc: [-260, 0, -1000, 2300, 6, -8, 0.68, 0.5, -60, -820, 14],
    tv: [760, -100, -1650, 3300, 14, -10, 0.25, 0.5, 230, -1200, 8],
    all: [-40, 0, -640, 3500, -4, -15, 0.7, 0.5, 0, 0, 0],
  },
  narrow: {
    hero: [-120, 20, -520, 4300, -14, -9, 0.5, 0.56, 0, 0, 0],
    phone: [-40, 30, -60, 3000, -26, -8, 0.5, 0.55, 0, 0, 0],
    pc: [-260, 0, -1000, 3900, 6, -8, 0.5, 0.56, -60, -820, 14],
    tv: [760, -100, -1650, 4600, 14, -10, 0.5, 0.56, 230, -1200, 8],
    all: [-40, 0, -640, 5600, -4, -15, 0.5, 0.56, 0, 0, 0],
  },
};

/* ---------- demos ---------- */

// Per demo: how long each step holds (ms; 0 = the last step, which stays), what the finger
// taps on that step (a target screens.js records as it draws), and which big screen besides
// the phone it plays on. Any step can be drawn from scratch (replay, reduced motion).
const SCRIPTS = {
  hero: { ms: [2200, 1400, 1900, 4600], back: true },
  lofi: { ms: [1900, 1500, 1400, 2300, 1400, 1900, 0], tap: { 2: "music", 3: "field", 4: "first" } },
  pc: { ms: [1900, 2100, 2000, 3200, 1900, 0], tap: { 1: "fp" }, screen: "pc" },
  tv: { ms: [1900, 1700, 1900, 1700, 2100, 0], screen: "tv" },
};

const demos = {};
for (const [name, s] of Object.entries(SCRIPTS)) {
  demos[name] = {
    ...s,
    name,
    step: still && !s.back ? s.ms.length - 1 : 0,
    t: 0,
    playing: false,
    played: still,
    log: $$(`.demo[data-for="${name}"] .log li`),
  };
}

const dirty = { phone: true, pc: true, tv: true };
const touchAll = () => Object.keys(dirty).forEach((k) => (dirty[k] = true));

const dark = new Set();
function lights(reason, off) {
  if (off) dark.add(reason);
  else dark.delete(reason);
  html.classList.toggle("dusk", dark.size > 0);
}

function apply(d) {
  d.log.forEach((li, i) => {
    li.classList.toggle("on", i <= d.step);
    li.classList.toggle("now", d.playing && i === d.step);
  });
  if (d.screen) dirty[d.screen] = true;
  if (d.name === current) dirty.phone = true;
  if (d.name === "hero") {
    html.classList.toggle("hearing", d.playing && d.step === 1);
    html.classList.toggle("lit", d.playing && d.step === 3); // the torch lights the room
  }
}

function advance(d, dt) {
  if (!d.playing) return;
  d.t += dt;
  const ms = d.ms[d.step];
  if (!ms || d.t >= ms) {
    d.t = 0;
    if (ms && d.step + 1 < d.ms.length) d.step++;
    else {
      d.playing = false;
      if (d.back) d.step = 0;
    }
    apply(d);
  }
}

function play(name) {
  const d = demos[name];
  Object.assign(d, { step: 0, t: 0, playing: true, played: true });
  apply(d);
}

/* ---------- the camera ---------- */

let W = 0,
  H = 0,
  dpr = 1,
  shotSet = CAMS.wide,
  anchors = [],
  cam = null,
  current = null,
  px = 0,
  py = 0,
  mx = 0,
  my = 0;

function measure() {
  W = stageEl.clientWidth;
  H = stageEl.clientHeight;
  dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  shotSet = innerWidth >= 900 ? CAMS.wide : CAMS.narrow;
  anchors = shots.map((s, i) => (i ? s.getBoundingClientRect().top + scrollY + s.offsetHeight / 2 - innerHeight / 2 : 0));
}

const smooth = (a, b, t) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};

function target() {
  const y = scrollY;
  let i = 0;
  while (i < anchors.length - 1 && y >= anchors[i + 1]) i++;
  const a = shotSet[shots[i].dataset.cam];
  if (i === anchors.length - 1) return [a, i];
  const t = Math.max(0, (y - anchors[i]) / (anchors[i + 1] - anchors[i]));
  const b = shotSet[shots[i + 1].dataset.cam],
    e = smooth(0.15, 0.85, t);
  return [a.map((v, j) => v + (b[j] - v) * e), t < 0.5 ? i : i + 1];
}

function focusShot(k) {
  const name = shots[k].dataset.demo ?? "hero";
  if (name === current) return;
  const was = demos[current];
  if (was?.back && was.playing) Object.assign(was, { step: 0, playing: false }), apply(was);
  current = name;
  dirty.phone = true;
  const d = demos[name];
  if (!d.played) play(name);
  else apply(d);
}

/* ---------- light ---------- */

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const TV_LIGHT = ["#4c6ef5", "#4c6ef5", "#ff8a4c", "#ff8a4c", "#c2477a", "#c2477a"].map(hex);
const glow = { tv: TV_LIGHT[0].slice(), pc: hex("#ff9f7a"), phone: hex("#46d9ea") };
let litK = 0,
  nightK = 1,
  nightOff = -1e9;

/* ---------- the loop ---------- */

let raf = 0,
  last = 0,
  visible = true,
  lost = false,
  shown = "";
const drawn = { phone: 0, pc: 0, tv: 0 }; // when each screen was last painted
const moving = { phone: false, pc: false, tv: false }; // still animating: repaint at 30 Hz

function frame(now) {
  raf = 0;
  const real = Math.min(250, now - (last || now)); // demos keep real time on slow devices
  const dt = Math.min(64, real);
  last = now;
  const [goal, k] = target();
  if (!cam || still) cam = goal.slice();
  else {
    const a = 1 - Math.exp(-dt / 160);
    cam = cam.map((v, j) => v + (goal[j] - v) * a);
  }
  const f = 1 - Math.exp(-dt / 400);
  mx += (px - mx) * f;
  my += (py - my) * f;
  // the text side stays paper; the camera says which side that is
  const lft = smooth(0.42, 0.6, cam[6]),
    rgt = smooth(0.58, 0.4, cam[6]);
  const key = lft.toFixed(3) + rgt.toFixed(3);
  if (shown !== key) {
    shown = key;
    stageEl.style.setProperty("--lft", lft.toFixed(3));
    stageEl.style.setProperty("--rgt", rgt.toFixed(3));
    html.classList.toggle("flip", rgt > 0.5);
  }
  focusShot(k);
  advance(demos[current], real);
  if (set && !lost && (html.classList.contains("night") || now - nightOff < 900)) draw(now, dt);
  if (visible) raf = requestAnimationFrame(frame);
}

function draw(now, dt) {
  const ease = 1 - Math.exp(-dt / 300);
  const tvTo = TV_LIGHT[demos.tv.step];
  glow.tv = glow.tv.map((v, i) => v + (tvTo[i] - v) * ease);
  litK += ((html.classList.contains("lit") ? 1 : 0) - litK) * ease;
  nightK += ((html.classList.contains("night") ? 1 : 0) - nightK) * ease;

  const st = { demos, app: current, now, hearing: html.classList.contains("hearing") };
  for (const name of ["phone", "pc", "tv"]) {
    if (dirty[name] || (moving[name] && now - drawn[name] > 33)) {
      dirty[name] = false;
      drawn[name] = now;
      moving[name] = screens.draw(name, st);
      set.upload(name, screens.canvas[name]);
    }
  }

  const [tx, ty, tz, d, yaw, pitch, sx, sy, qx, qz, qr] = cam;
  const bob = still ? 0 : 0.5 - 0.5 * Math.cos((now / 7000) * Math.PI * 2);
  const level = live.level * 0.6 + (st.hearing && !still ? Math.sin(now / 160) * 0.025 : 0);
  set.render({
    W,
    H,
    dpr,
    cam: [tx, ty, tz, d, yaw + mx * 4, pitch - my * 2.5, sx * W, sy * H],
    phone: [qx, qz, qr, -14 * bob, bob],
    lights: glow,
    glow: 0.35 + 0.65 * nightK,
    amb: 0.3 + 0.35 * (1 - nightK) + 0.3 * litK,
    key: 0.16 + 0.34 * (1 - nightK) + 0.35 * litK,
    lit: litK,
    sphere: { a: screens.heroWeight(now), R: 67.5 * (1 + level), rot: still ? 0.6 : now / 9000 },
  });
}

function wake() {
  if (!raf && visible) {
    last = 0;
    raf = requestAnimationFrame(frame);
  }
}

measure();
for (const d of Object.values(demos)) apply(d);
$$(".wave i").forEach((el, i) => el.style.setProperty("--i", i));
addEventListener("resize", measure);
addEventListener("load", measure); // fonts and the image change section heights
// Screens are painted with the page's fonts; repaint once they've arrived.
Promise.all(
  ["200 20px Geist", "300 20px Geist", "400 20px Geist", "500 20px Geist", "600 20px Geist", "700 20px Geist", "500 20px 'Geist Mono'", "700 20px 'Geist Mono'", "400 20px Fraunces"].map((f) =>
    document.fonts.load(f).catch(() => {}),
  ),
).then(touchAll);
canvas.addEventListener("webglcontextlost", (e) => {
  e.preventDefault();
  lost = true;
});
canvas.addEventListener("webglcontextrestored", () => {
  set.init();
  touchAll();
  lost = false;
});
new IntersectionObserver(([e]) => {
  visible = e.isIntersecting;
  const h = demos.hero;
  if (!visible && h.playing) Object.assign(h, { step: 0, playing: false }), apply(h); // don't leave the torch on
  wake();
}).observe($(".tour"));
new IntersectionObserver(
  ([e]) => {
    html.classList.toggle("night", e.isIntersecting);
    if (!e.isIntersecting) nightOff = performance.now();
  },
  { rootMargin: "-50% 0px -50% 0px" },
).observe($(".tour"));
if (matchMedia("(pointer: fine)").matches && !still) {
  addEventListener("pointermove", (e) => {
    px = e.clientX / innerWidth - 0.5;
    py = e.clientY / innerHeight - 0.5;
  });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-replay]");
  if (b) play(b.dataset.replay);
});
wake();

/* ---------- what the talk bar can ask for ---------- */

export const live = { level: 0 };
export const stage = {
  // Fly to a demo's chapter and run it from the start.
  play(name) {
    const s = shots.find((x) => x.dataset.demo === name);
    if (s && name !== "hero") s.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
    else if (s) scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
    play(name);
  },
  get inTour() {
    return html.classList.contains("night");
  },
  stop() {
    const d = demos[current];
    if (d?.playing) {
      d.playing = false;
      apply(d);
    }
    lights("torch", false);
  },
  lights,
  set hearing(on) {
    html.classList.toggle("hearing", on);
    dirty.phone = true;
  },
};
