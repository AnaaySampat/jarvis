/* screens.js — what the phone, the monitor and the TV show, painted with Canvas 2D in each
   screen's own CSS-pixel layout. A paint draws a whole screen from the demos' state, so any
   step can be drawn from scratch (replay, reduced motion). While something on a screen is
   still moving (a fade, typing, a spinner) draw() returns true and stage.js paints it again,
   at most 30 times a second; otherwise a screen is only repainted when its state changes.
   The apps are generic stand-ins, recreated for the demos, not any real product's UI. */
import { DEVICES } from "./set.js";

// texels per CSS px: enough for the closest shot on a 2x display, no more (every texel is re-uploaded)
const SCALE = { phone: 1.5, pc: 1.25, tv: 1 };
const SANS = "Geist, system-ui, sans-serif";
const MONO = '"Geist Mono", ui-monospace, monospace';
const SERIF = "Fraunces, Georgia, serif";

let NOW = 0,
  STILL = false,
  busy = false;

/* ---------- time: fades, timers, typing ---------- */

const easeOut = (x) => 1 - (1 - x) ** 3;
const easeInOut = (x) => x * x * (3 - 2 * x);
const fades = new Map();
const level = (v) => (STILL ? v.to : v.from + (v.to - v.from) * easeOut(Math.min(1, (NOW - v.t0) / v.dur)));
// 0..1 for something that is shown when `on`, easing over `dur` ms after it changes.
function o(key, on, dur = 350) {
  const to = on ? 1 : 0;
  let v = fades.get(key);
  if (!v) fades.set(key, (v = { from: to, to, t0: -1e9, dur }));
  if (v.to !== to) Object.assign(v, { from: level(v), to, t0: NOW, dur });
  const x = level(v);
  if (x !== to) busy = true;
  return x;
}
// ms since something turned on (-1 while it's off).
const starts = new Map();
function since(key, on) {
  if (!on) {
    starts.delete(key);
    return -1;
  }
  if (STILL) return 1e9;
  if (!starts.has(key)) starts.set(key, NOW);
  return NOW - starts.get(key);
}
// The text typed so far on step n (all of it after, none before).
function typed(d, n, full) {
  if (d.step > n) return full;
  if (d.step < n) return "";
  const k = Math.ceil(full.length * Math.min(1, d.t / (d.ms[n] * 0.7 || 1)));
  if (k < full.length && d.playing) busy = true;
  return full.slice(0, k);
}
const on = (d, a, b = a) => d.step >= a && d.step <= b;

/* ---------- drawing ---------- */

const clear = (h) => `rgba(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join()},0)`;
function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}
function box(g, x, y, w, h, r, fill, line) {
  rr(g, x, y, w, h, r);
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (line) {
    rr(g, x + 0.5, y + 0.5, w - 1, h - 1, Array.isArray(r) ? r.map((v) => Math.max(0, v - 0.5)) : Math.max(0, r - 0.5));
    g.strokeStyle = line;
    g.lineWidth = 1;
    g.stroke();
  }
}
function font(g, size, w = 400, face = SANS, ls = 0) {
  g.font = `${w} ${size}px ${face}`;
  g.letterSpacing = `${ls}px`;
}
function txt(g, s, x, y, size, { w = 400, color = "#fff", face = SANS, align = "left", ls = 0 } = {}) {
  font(g, size, w, face, ls);
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = "middle";
  g.fillText(s, x, y);
  return g.measureText(s).width;
}
function wrap(g, s, max) {
  const lines = [];
  let line = "";
  for (const word of s.split(" ")) {
    const t = line ? `${line} ${word}` : word;
    if (line && g.measureText(t).width > max) {
      lines.push(line);
      line = word;
    } else line = t;
  }
  return [...lines, line];
}
// CSS linear-gradient(deg) across a box.
function lin(g, x, y, w, h, deg, stops) {
  const a = (deg * Math.PI) / 180,
    dx = Math.sin(a),
    dy = -Math.cos(a);
  const len = Math.abs(w * dx) + Math.abs(h * dy),
    cx = x + w / 2,
    cy = y + h / 2;
  const gr = g.createLinearGradient(cx - (dx * len) / 2, cy - (dy * len) / 2, cx + (dx * len) / 2, cy + (dy * len) / 2);
  for (const [at, c] of stops) gr.addColorStop(at, c);
  return gr;
}
// CSS radial-gradient(rx ry at cx cy) filling a box.
function oval(g, x, y, w, h, cx, cy, rx, ry, stops) {
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  g.translate(cx, cy);
  g.scale(1, ry / rx);
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, rx);
  for (const [at, c] of stops) gr.addColorStop(at, c);
  g.fillStyle = gr;
  g.fillRect(x - cx, ((y - cy) * rx) / ry, w, (h * rx) / ry);
  g.restore();
}
function orb(g, cx, cy, r, glow = 0.55, ring = 0) {
  g.save();
  if (ring > 0) {
    g.beginPath();
    g.arc(cx, cy, r + 7 * ring, 0, Math.PI * 2);
    g.fillStyle = `rgba(70,217,234,${0.25 * ring})`;
    g.fill();
  }
  g.shadowColor = `rgba(70,217,234,${glow + 0.25 * ring})`;
  g.shadowBlur = 14 + 12 * ring;
  const gr = g.createRadialGradient(cx - 0.3 * r, cy - 0.4 * r, 0, cx - 0.3 * r, cy - 0.4 * r, r * 1.75);
  gr.addColorStop(0, "#c8fbff");
  gr.addColorStop(0.35, "#34c6d8");
  gr.addColorStop(0.75, "#0e5d6c");
  gr.addColorStop(1, "#08323b");
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fillStyle = gr;
  g.fill();
  g.restore();
}
function spinner(g, cx, cy) {
  const a = STILL ? 0 : ((NOW % 800) / 800) * Math.PI * 2;
  busy = true;
  g.beginPath();
  g.arc(cx, cy, 5.5, a, a + Math.PI * 1.5);
  g.strokeStyle = "#46d9ea";
  g.lineWidth = 2;
  g.stroke();
}
// The orange sweep JARVIS's check makes down a screen.
function scan(g, w, h, key, on) {
  const e = since(key, on);
  if (e < 0 || e >= 1500) return;
  busy = true;
  const top = -0.3 * h + easeInOut(e / 1500) * 1.3 * h,
    bh = 0.3 * h;
  const gr = g.createLinearGradient(0, top, 0, top + bh);
  gr.addColorStop(0, "rgba(255,110,50,0)");
  gr.addColorStop(0.7, "rgba(255,110,50,0.28)");
  gr.addColorStop(0.98, "rgba(255,140,80,0.7)");
  gr.addColorStop(1, "rgba(255,140,80,0)");
  g.fillStyle = gr;
  g.fillRect(0, top, w, bh);
}

/* ---------- the phone (300 × 648) ---------- */

const hits = {}; // tap targets, as drawn: [x, y, w, h]

function statusBar(g, torch) {
  txt(g, "9:41", 26, 22.8, 13, { w: 600, color: "#e9f1f3" });
  g.globalAlpha = 0.85;
  g.strokeStyle = "#e9f1f3";
  g.lineWidth = 1.5;
  rr(g, 250.75, 18, 22.5, 9.5, 2.5);
  g.stroke();
  g.fillStyle = "#e9f1f3";
  g.fillRect(252.5, 19.8, 13.5, 6);
  g.globalAlpha = torch;
  if (torch > 0) {
    g.beginPath();
    for (const [x, y] of [
      [0, 0],
      [10, 0],
      [7.5, 5.4],
      [7.5, 12],
      [2.5, 12],
      [2.5, 5.4],
    ])
      g.lineTo(228 + x, 15 + y);
    g.fillStyle = "#ffd66b";
    g.fill();
  }
  g.globalAlpha = 1;
}

function bar(g, label, opts = {}) {
  box(g, 12, 578, 276, 56, 28, "#0d1215", "#1c2428");
  if (label) txt(g, label, 33, 606, 14, { color: "#8d9da4" });
  const ring = opts.hearing && !STILL ? 0.5 - 0.5 * Math.cos((NOW / 900) * Math.PI * 2) : 0;
  if (opts.hearing) busy = true;
  orb(g, 258, 606, 20, 0.55, ring);
}

const APPS = {
  hero(g, st) {
    const d = st.demos.hero;
    oval(g, 0, 0, 300, 648, 150, 142.6, 360, 388.8, [
      [0, "#0d1a20"],
      [0.7, "#050709"],
    ]);
    // the sphere sits at (150, 177): set.js draws it
    let a = o("hero.greet", on(d, 0, 2));
    if (a > 0) {
      g.globalAlpha = a;
      g.fillStyle = "#46d9ea";
      g.fillRect(22, 318, 26, 2);
      txt(g, "Good evening.", 22, 355, 31, { w: 300, color: "#e9f1f3", ls: -0.62 });
      txt(g, "It’s 18° and clear.", 22, 390, 15, { color: "#93a4ab" });
      ["Movie night", "Turn on the flashlight"].forEach((s, i) => {
        const y = 418 + i * 58;
        box(g, 22, y, 256, 50, 14, "#0c1013", "#1d2428");
        box(g, 35, y + 12, 26, 26, 8, "#0f2a30");
        g.beginPath();
        g.moveTo(45, y + 20);
        g.lineTo(53, y + 25);
        g.lineTo(45, y + 30);
        g.fillStyle = "#46d9ea";
        g.fill();
        txt(g, s, 73, y + 25, 14, { color: "#e9f1f3" });
      });
    }
    a = o("hero.said", on(d, 3));
    if (a > 0) {
      g.globalAlpha = a;
      txt(g, "Turn on the flashlight", 22, 339.5, 14, { color: "#93a4ab" });
      txt(g, "Flashlight on.", 22, 377, 38, { w: 300, color: "#e9f1f3", ls: -0.95 });
    }
    g.globalAlpha = 1;
    bar(g, null, { hearing: st.hearing });
    const ph = [
      ["Ask, or say “Hey Jarvis”", d.step === 0 || d.step === 3, "#8d9da4"],
      ["Listening…", d.step === 1, "#8d9da4"],
      [typed(d, 2, "Turn on the flashlight"), d.step === 2, "#e9f1f3"],
    ];
    ph.forEach(([s, show, color], i) => {
      const k = o(`hero.ph${i}`, show);
      if (k > 0 && s) {
        g.globalAlpha = k;
        txt(g, s, 33, 606, 14, { color });
      }
    });
    g.globalAlpha = 1;
  },

  lofi(g, st) {
    const d = st.demos.lofi;
    g.fillStyle = lin(g, 0, 0, 300, 648, 160, [
      [0, "#2b2147"],
      [0.55, "#121826"],
      [1, "#0a1418"],
    ]);
    g.fillRect(0, 0, 300, 648);
    let a = o("lofi.launcher", on(d, 0, 2));
    if (a > 0) {
      g.globalAlpha = a;
      txt(g, "9:41", 22, 124, 64, { w: 200, color: "#e9f1f3", ls: -1.92 });
      txt(g, "Thursday, 4 December", 22, 173.5, 14, { color: "#c8cbd6" });
      const icons = [
        ["Phone", "#2fb36b"],
        ["Chat", "#3a7bfd"],
        ["Camera", "#8a8f98"],
        ["Music", "#ff5a36"],
        ["Notes", "#f5b301"],
        ["Maps", "#6d5df5"],
        ["Clock", "#14b8c8"],
        ["Files", "#40444b"],
      ];
      icons.forEach(([name, c], i) => {
        const cx = 48 + (i % 4) * 68,
          y = 326 + Math.floor(i / 4) * 98;
        box(
          g,
          cx - 27,
          y,
          54,
          54,
          17,
          lin(g, cx - 27, y, 54, 54, 150, [
            [0, mix(c, "#ffffff", 0.3)],
            [0.6, c],
            [1, c],
          ]),
        );
        txt(g, name, cx, y + 68.5, 11, { color: "#dfe3ea", align: "center" });
        if (name === "Music") hits.music = [cx - 27, y, 54, 54];
      });
    }
    a = o("lofi.music", d.step >= 3);
    if (a > 0) {
      g.globalAlpha = a;
      g.fillStyle = "#0c0d10";
      g.fillRect(0, 0, 300, 648);
      txt(g, "Music", 18, 71.5, 26, { w: 700, color: "#fff", ls: -0.52 });
      box(g, 18, 101, 264, 42, 12, "#1d1f24");
      g.beginPath();
      g.arc(37, 119, 4, 0, Math.PI * 2);
      g.strokeStyle = "#9aa0aa";
      g.lineWidth = 2;
      g.stroke();
      const q = typed(d, 3, "lofi");
      txt(g, q || "Search", 58, 122, 15, { color: q ? "#fff" : "#8a909a" });
      hits.field = [18, 101, 264, 42];
      const home = o("lofi.home", on(d, 3)) * a;
      if (home > 0) {
        g.globalAlpha = home;
        txt(g, "Recently played", 18, 179, 16, { w: 600, color: "#fff" });
        [
          ["#39304f", "#1d2b3a"],
          ["#5a2d2d", "#2b1d3a"],
          ["#1d4a3a", "#1d2b3a"],
          ["#39304f", "#1d2b3a"],
        ].forEach(([c1, c2], i) => {
          const x = 18 + (i % 2) * 138,
            y = 201.6 + Math.floor(i / 2) * 138;
          box(g, x, y, 126, 126, 10, lin(g, x, y, 126, 126, 135, [[0, c1], [1, c2]]));
        });
      }
      const res = o("lofi.results", d.step >= 4) * a;
      if (res > 0) {
        g.globalAlpha = res;
        [
          ["Lofi beats", "Playlist", "#ff9a62", "#7b4dff"],
          ["Lofi study mix", "Playlist", "#3bd1b0", "#2a5cff"],
          ["Lofi rain", "Album", "#ffd36b", "#ff5a8a"],
        ].forEach(([t, s, c1, c2], i) => {
          const y = 168 + i * 68;
          box(g, 18, y + 8, 52, 52, 8, lin(g, 18, y + 8, 52, 52, 135, [[0, c1], [1, c2]]));
          txt(g, t, 82, y + 26, 15, { w: 600, color: "#fff" });
          txt(g, s, 82, y + 44, 12, { color: "#8a909a" });
        });
        hits.first = [18, 168, 264, 68];
      }
      const now = o("lofi.now", d.step >= 5, 450) * a;
      if (now > 0) {
        g.globalAlpha = now;
        const y = 570 + 20 * (1 - now / a);
        box(g, 10, y, 280, 64, 14, "#2b2147");
        box(g, 20, y + 10, 44, 44, 6, lin(g, 20, y + 10, 44, 44, 135, [[0, "#ff9a62"], [1, "#7b4dff"]]));
        txt(g, "Lofi beats", 76, y + 23, 15, { w: 600, color: "#fff" });
        txt(g, "Playing", 76, y + 42, 12, { color: "#b8b0d6" });
        const f = STILL ? 0 : Math.floor(NOW / 267) % 3;
        if (!STILL) busy = true;
        const hs = [
          [0.6, 1, 0.4],
          [1, 0.4, 0.8],
          [0.3, 0.7, 1],
        ][f];
        g.fillStyle = "#fff";
        hs.forEach((k, i) => g.fillRect(256 + i * 9, y + 41 - 18 * k, 4, 18 * k));
      }
      scan(g, 300, 648, "lofi.scan", on(d, 5));
    }
    a = o("lofi.assist", on(d, 0), 450);
    if (a > 0) {
      g.globalAlpha = a;
      const y = 566 + 24 * (1 - a);
      box(g, 12, y, 276, 68, 26, "rgba(10,14,17,0.92)", "#222b30");
      orb(g, 46, y + 34, 17);
      txt(g, "Play some lofi", 75, y + 34, 17, { color: "#e9f1f3" });
    }
    a = o("lofi.stop", on(d, 1, 5), 450);
    if (a > 0) {
      g.globalAlpha = a;
      font(g, 12, 700, MONO, 1.68);
      const w = g.measureText("STOP").width + 40,
        y = 44 - 10 * (1 - a);
      g.save();
      g.shadowColor = "rgba(224,49,49,0.45)";
      g.shadowBlur = 14;
      g.shadowOffsetY = 4;
      box(g, 150 - w / 2, y, w, 30, 15, "#e03131");
      g.restore();
      txt(g, "STOP", 150 + 0.84, y + 15.5, 12, { w: 700, face: MONO, ls: 1.68, align: "center" });
    }
    a = o("lofi.toast", on(d, 6), 450);
    if (a > 0) {
      g.globalAlpha = a;
      const y = 508 + 14 * (1 - a);
      box(g, 12, y, 276, 52, 22, "rgba(8,11,13,0.94)", "#22303a");
      orb(g, 42, y + 26, 13);
      txt(g, "Playing Lofi beats.", 67, y + 26, 15, { color: "#e9f1f3" });
    }
    g.globalAlpha = 1;
  },

  pc(g, st) {
    const d = st.demos.pc;
    chat(g, "Your PC", "On my PC, start a shopping list in Notes", [
      ["Working on your PC…", on(d, 2, 4), true],
      ["Done. The list is open in Notes on your PC.", on(d, 5), false, "#1f4a3a"],
    ]);
    const a = o("pc.sheet", on(d, 1), 450);
    if (a > 0) {
      g.globalAlpha = a;
      const y = 437.3 + 30 * (1 - a);
      box(g, 8, y, 284, 202.7, 28, "#1b1f23");
      txt(g, "Run this on your PC?", 150, y + 34, 18, { w: 600, color: "#e9f1f3", align: "center" });
      txt(g, "Start a shopping list in Notes", 150, y + 61.5, 13.5, { color: "#a9b3b8", align: "center" });
      const cy = y + 121.5;
      g.save();
      g.beginPath();
      g.arc(150, cy, 28.9, 0, Math.PI * 2);
      g.clip();
      g.strokeStyle = "#46d9ea";
      g.lineWidth = 1.5;
      for (let r = 0.75; r < 60; r += 6) {
        g.beginPath();
        g.arc(150, cy - 31 + 38.4, r, 0, Math.PI * 2);
        g.stroke();
      }
      g.restore();
      g.beginPath();
      g.arc(150, cy, 30, 0, Math.PI * 2);
      g.strokeStyle = "#46d9ea";
      g.lineWidth = 2;
      g.stroke();
      txt(g, "Touch the fingerprint sensor", 150, y + 172.5, 12, { color: "#8b969b", align: "center" });
      hits.fp = [119, cy - 31, 62, 62];
    }
    g.globalAlpha = 1;
  },

  tv(g, st) {
    const d = st.demos.tv;
    chat(g, "Living room TV", "Play Starfall episode 1 on the TV", [
      ["On the TV…", on(d, 1, 4), true],
      ["Episode 1 of Starfall is playing on the TV.", on(d, 5), false, "#1f4a3a"],
    ]);
  },
};

// A chat with one of JARVIS's paired devices: header, your message, its replies.
function chat(g, title, mine, replies) {
  oval(g, 0, 0, 300, 648, 150, 0, 360, 324, [
    [0, "#0b1418"],
    [0.7, "#050709"],
  ]);
  g.save();
  g.shadowColor = "#3ecf8e";
  g.shadowBlur = 8;
  g.beginPath();
  g.arc(26, 64.8, 4, 0, Math.PI * 2);
  g.fillStyle = "#3ecf8e";
  g.fill();
  g.restore();
  txt(g, title, 38, 64.8, 13, { w: 600, color: "#9fb0b6" });
  g.fillStyle = "#172026";
  g.fillRect(20, 85.5, 260, 1);
  let y = 102.5;
  const bubble = (s, me, spin, border, a) => {
    font(g, 14.5);
    const lines = wrap(g, s, 193.6 - (spin ? 22 : 0));
    const tw = Math.max(...lines.map((l) => g.measureText(l).width)) + (spin ? 22 : 0);
    const w = tw + 30,
      h = lines.length * 19.6 + 22,
      x = me ? 280 - w : 20;
    if (a > 0) {
      g.globalAlpha = a;
      box(g, x, y, w, h, me ? [18, 18, 6, 18] : [18, 18, 18, 6], me ? "#134651" : "#10171b", me ? "#1b5a67" : border || "#1a252b");
      if (spin) spinner(g, x + 21.5, y + h / 2);
      lines.forEach((l, i) => txt(g, l, x + 15 + (spin ? 22 : 0), y + 21 + i * 19.6, 14.5, { color: "#e9f1f3" }));
      g.globalAlpha = 1;
    }
    y += h + 10;
  };
  bubble(mine, true, false, null, 1);
  replies.forEach(([s, show, spin, border], i) => bubble(s, false, spin, border, o(`${title}.${i}`, show)));
  bar(g, "Ask, or say “Hey Jarvis”");
}

function mix(a, b, k) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * k)).join()})`;
}

// The finger: glides to whatever this step taps, then presses it.
const touch = { fx: 0, fy: 0, tx: 0, ty: 0, t0: -1e9, key: "" };
function finger(g, st) {
  const d = st.demos[st.app];
  const name = d?.tap?.[d.step];
  const r = name && hits[name];
  const pos = () => {
    const k = STILL ? 1 : easeOut(Math.min(1, (NOW - touch.t0) / 600));
    return [touch.fx + (touch.tx - touch.fx) * k, touch.fy + (touch.ty - touch.fy) * k];
  };
  if (r) {
    const key = st.app + d.step;
    if (key !== touch.key) {
      const [cx, cy] = touch.key ? pos() : [r[0] + r[2] / 2, r[1] + r[3] / 2 + 90];
      Object.assign(touch, { fx: cx, fy: cy, tx: r[0] + r[2] / 2, ty: r[1] + r[3] / 2, t0: NOW, key });
    }
  } else touch.key = "";
  const a = o("touch", !!r, 300);
  if (a <= 0) return;
  const [x, y] = pos();
  const e = NOW - touch.t0;
  if (!STILL && e < 1200) busy = true;
  const p = (e - 550) / 550;
  const k = STILL || p <= 0 || p >= 1 ? 0 : p < 0.4 ? p / 0.4 : 1 - (p - 0.4) / 0.6;
  const s = 20 * (1 - 0.28 * k);
  g.globalAlpha = a;
  g.beginPath();
  g.arc(x, y, s, 0, Math.PI * 2);
  g.fillStyle = `rgba(255,255,255,${0.28 + 0.32 * k})`;
  g.fill();
  g.beginPath();
  g.arc(x, y, s - 1, 0, Math.PI * 2);
  g.strokeStyle = "rgba(255,255,255,0.85)";
  g.lineWidth = 2;
  g.stroke();
  g.globalAlpha = 1;
}

let layer = null;
function drawPhone(g, st) {
  const app = st.app || "hero";
  g.fillStyle = "#06080a";
  g.fillRect(0, 0, 300, 648);
  for (const k of Object.keys(hits)) delete hits[k];
  // apps cross-fade: the others first, the current one on top
  const names = Object.keys(APPS);
  const w = Object.fromEntries(names.map((n) => [n, o(`app.${n}`, n === app, 450)]));
  for (const n of names) if (n !== app && w[n] > 0) APPS[n](g, st);
  if (w[app] >= 1) APPS[app](g, st);
  else {
    layer ??= Object.assign(document.createElement("canvas"), { width: g.canvas.width, height: g.canvas.height });
    const l = layer.getContext("2d");
    l.setTransform(SCALE.phone, 0, 0, SCALE.phone, 0, 0);
    l.clearRect(0, 0, 300, 648);
    APPS[app](l, st);
    g.globalAlpha = w[app];
    g.drawImage(layer, 0, 0, 300, 648);
    g.globalAlpha = 1;
  }
  statusBar(g, app === "hero" ? o("hero.torch", on(st.demos.hero, 3)) : 0);
  finger(g, st);
}

/* ---------- the PC (932 × 514) ---------- */

function drawPC(g, st) {
  const d = st.demos.pc;
  g.fillStyle = lin(g, 0, 0, 932, 514, 135, [
    [0, "#f3a07a"],
    [0.6, "#b58ad9"],
    [1, "#6f7ff0"],
  ]);
  g.fillRect(0, 0, 932, 514);
  oval(g, 0, 0, 932, 514, 838.8, 462.6, 652.4, 411.2, [
    [0, "#7d6bff"],
    [0.6, clear("#7d6bff")],
  ]);
  oval(g, 0, 0, 932, 514, 186.4, 51.4, 745.6, 462.6, [
    [0, "#ffb489"],
    [0.6, clear("#ffb489")],
  ]);
  // dock
  font(g, 13, 500);
  const dw = 28 + 5 * 34 + 5 * 10 + 8 + g.measureText("8:41 PM").width,
    dx = 466 - dw / 2;
  box(g, dx, 452, dw, 50, 16, "rgba(255,255,255,0.55)");
  ["#e8590c", "#f5b301", "#3a7bfd", "#2fb36b", "#e8590c"].forEach((c, i) => box(g, dx + 14 + i * 44, 460, 34, 34, 9, c));
  txt(g, "8:41 PM", dx + 14 + 5 * 44 + 8, 477, 13, { w: 500, color: "#222" });

  let a = o("pc.notes", d.step >= 3, 450);
  if (a > 0) {
    g.save();
    g.globalAlpha = a;
    const s = 0.96 + 0.04 * a;
    g.translate(410, 226);
    g.scale(s, s);
    g.translate(-410, -226);
    g.shadowColor = "rgba(40,20,60,0.35)";
    g.shadowBlur = 60;
    g.shadowOffsetY = 30;
    box(g, 150, 56, 520, 340, 12, "#fffdf6");
    g.shadowColor = "transparent";
    g.save();
    rr(g, 150, 56, 520, 340, 12);
    g.clip();
    g.fillStyle = "#f3efe2";
    g.fillRect(150, 56, 520, 42.9);
    g.restore();
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      g.arc(172 + i * 19, 77.5, 6, 0, Math.PI * 2);
      g.fillStyle = "#d9d4c4";
      g.fill();
    }
    txt(g, "Notes", 231, 77.5, 14, { w: 600, color: "#555" });
    typed(d, 3, "Shopping list\n– milk\n– eggs\n– bread\n– coffee")
      .split("\n")
      .forEach((l, i) => txt(g, l, 174, 116.9 + 17 + i * 34.1, 22, { w: i ? 400 : 700, color: "#1d1d1f" }));
    g.restore();
  }
  a = o("pc.search", on(d, 2));
  if (a > 0) {
    g.save();
    g.globalAlpha = a;
    const y = 120 + 10 * (1 - a);
    g.shadowColor = "rgba(40,20,60,0.35)";
    g.shadowBlur = 60;
    g.shadowOffsetY = 30;
    box(g, 236, y, 460, 127, 18, "rgba(250,250,252,0.95)");
    g.restore();
    g.globalAlpha = a;
    g.beginPath();
    g.arc(266.5, y + 33.5, 5.25, 0, Math.PI * 2);
    g.strokeStyle = "#888";
    g.lineWidth = 2.5;
    g.stroke();
    const q = typed(d, 2, "Notes");
    const w = txt(g, q, 288, y + 36, 22, { color: "#1d1d1f" });
    busy = true;
    if (STILL || Math.floor(NOW / 500) % 2 === 0) {
      g.fillStyle = "#3a7bfd";
      g.fillRect(288 + w + 2, y + 24, 2, 24.2);
    }
    g.fillStyle = "#e3e3e8";
    g.fillRect(246, y + 62, 440, 1);
    box(g, 246, y + 71, 440, 46, 10, "#3a7bfd");
    box(g, 260, y + 81, 26, 26, 7, "#f5b301");
    txt(g, "Notes", 298, y + 94, 17, { w: 600, color: "#fff" });
    g.globalAlpha = a * 0.8;
    txt(g, "App", 672, y + 94, 17, { color: "#fff", align: "right" });
    g.globalAlpha = 1;
  }
  scan(g, 932, 514, "pc.scan", on(d, 4));
}

/* ---------- the TV (1296 × 736) ---------- */

let scene = null;
// The film's still parts (sky, stars, moon, hills), painted once, at the scene's size.
function paintScene() {
  const W = 1399.7,
    H = 794.9,
    s = SCALE.tv;
  const c = Object.assign(document.createElement("canvas"), { width: Math.round(W * s), height: Math.round(H * s) });
  const g = c.getContext("2d");
  g.scale(s, s);
  const sky = g.createLinearGradient(0, 0, 0, H);
  [
    [0, "#070a24"],
    [0.38, "#1d1650"],
    [0.66, "#6b2f63"],
    [0.92, "#e0744a"],
    [1, "#ffb36b"],
  ].forEach(([at, col]) => sky.addColorStop(at, col));
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  const top = H * 0.55;
  for (const [ox, oy, tw, th, r, col] of [
    [0, 0, 97, 83, 1.5, "255,255,255"],
    [41, 29, 131, 109, 1.3, "255,251,232"],
    [70, 55, 211, 173, 1.9, "255,255,255"],
  ])
    for (let x = ox - tw + tw / 2; x < W; x += tw)
      for (let y = oy - th + th / 2; y < top; y += th) {
        if (y < 0) continue;
        g.fillStyle = `rgba(${col},${(1 - y / top).toFixed(3)})`;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
  const mx = W * 0.63 + 85,
    my = H * 0.13 + 85;
  const halo = g.createRadialGradient(mx, my, 60, mx, my, 85 + 24 + 110);
  halo.addColorStop(0, "rgba(255,214,150,0.32)");
  halo.addColorStop(0.25, "rgba(255,214,150,0.25)");
  halo.addColorStop(1, "rgba(255,214,150,0)");
  g.fillStyle = halo;
  g.fillRect(mx - 240, my - 240, 480, 480);
  const moon = g.createRadialGradient(mx - 27.2, my - 30.6, 0, mx - 27.2, my - 30.6, 161);
  moon.addColorStop(0, "#fff8e6");
  moon.addColorStop(0.58, "#f2d6a2");
  moon.addColorStop(1, "#cfa26e");
  g.beginPath();
  g.arc(mx, my, 85, 0, Math.PI * 2);
  g.fillStyle = moon;
  g.fill();
  for (const [hgt, col, pts] of [
    [0.46, "#2b1631", [0, 58, 9, 42, 17, 52, 28, 26, 39, 47, 48, 35, 59, 55, 71, 31, 83, 50, 92, 38, 100, 52]],
    [0.3, "#0c0710", [0, 40, 12, 62, 24, 34, 37, 58, 52, 30, 64, 55, 78, 36, 90, 60, 100, 44]],
  ]) {
    const y0 = H * (1 - hgt),
      h = H * hgt;
    g.beginPath();
    for (let i = 0; i < pts.length; i += 2) g.lineTo((pts[i] / 100) * W, y0 + (pts[i + 1] / 100) * h);
    g.lineTo(W, H);
    g.lineTo(0, H);
    g.fillStyle = col;
    g.fill();
  }
  return c;
}

function drawTV(g, st) {
  const d = st.demos.tv;
  g.fillStyle = "#0b0d12";
  g.fillRect(0, 0, 1296, 736);
  let a = o("tv.launch", on(d, 0, 1));
  if (a > 0) {
    g.globalAlpha = a;
    oval(g, 0, 0, 1296, 736, 1036.8, 0, 1166.4, 588.8, [
      [0, "#1d2a44"],
      [0.7, "#0b0d12"],
    ]);
    txt(g, "8:41 PM", 1226, 64.3, 22, { color: "#c9ced6", align: "right" });
    txt(g, "Apps", 70, 70.3, 22, { w: 600, color: "#dde1e7" });
    [
      ["Watch", "#e8590c"],
      ["Video", "#c92a2a"],
      ["Music", "#2f9e44"],
      ["Photos", "#1971c2"],
      ["Settings", "#5c5f66"],
    ].forEach(([name, c], i) => {
      const x = 70 + i * 218;
      box(g, x, 102.6, 196, 110, 14, lin(g, x, 102.6, 196, 110, 135, [[0, c], [1, mix(c, "#000000", 0.45)]]));
      txt(g, name, x + 16, 102.6 + 83, 20, { w: 600, color: "#f1f3f5" });
      if (!i) {
        rr(g, x - 6, 96.6, 208, 122, 20);
        g.strokeStyle = "#fff";
        g.lineWidth = 4;
        g.stroke();
      }
    });
    txt(g, "Continue watching", 70, 296.9, 22, { w: 600, color: "#dde1e7" });
    [
      ["#3b2f63", "#16233b"],
      ["#6b3a2a", "#1c1d33"],
      ["#1f5145", "#10202e"],
      ["#4d4a1f", "#2a1d33"],
    ].forEach(([c1, c2], i) => {
      const x = 70 + i * 284;
      box(g, x, 329.2, 262, 147, 12, lin(g, x, 329.2, 262, 147, 135, [[0, c1], [1, c2]]));
    });
  }
  a = o("tv.detail", on(d, 2, 3));
  if (a > 0) {
    g.globalAlpha = a;
    const aw = 678.9;
    g.fillStyle = "#07080c";
    g.fillRect(0, 0, 1296, 736);
    g.fillStyle = lin(g, 0, 0, aw, 736, 160, [
      [0, "#241a4d"],
      [1, "#0c1024"],
    ]);
    g.fillRect(0, 0, aw, 736);
    oval(g, 0, 0, aw, 736, aw * 0.3, 736 * 0.8, aw * 0.6, 736 * 0.6, [
      [0, "#ff6a3d"],
      [0.7, clear("#ff6a3d")],
    ]);
    oval(g, 0, 0, aw, 736, aw * 0.6, 736 * 0.4, aw * 0.4, 736 * 0.5, [
      [0, "#ffcf8a"],
      [0.7, clear("#ffcf8a")],
    ]);
    g.fillStyle = lin(g, 0, 0, aw, 736, 90, [
      [0.6, clear("#07080c")],
      [1, "#07080c"],
    ]);
    g.fillRect(0, 0, aw, 736);
    const x = aw + 10;
    txt(g, "SERIES · 8 EPISODES", x, 120.4, 16, { w: 500, face: MONO, color: "#ff9a62", ls: 2.24 });
    txt(g, "Starfall", x - 3, 184.8, 84, { face: SERIF, color: "#f1f3f5", ls: -2.52 });
    txt(g, "Season 1", x, 251.1, 22, { color: "#aab1bb" });
    const f = o("tv.focus", on(d, 3), 300);
    ["1 · Signal", "2 · Drift", "3 · Landfall"].forEach((ep, i) => {
      const y = 291.4 + i * 66.6,
        w = 547.1,
        k = i ? 0 : f;
      g.save();
      g.translate(x + w / 2, y + 28.3);
      g.scale(1 + 0.04 * k, 1 + 0.04 * k);
      box(g, -w / 2, -28.3, w, 56.6, 10, k ? mix("#141823", "#f1f3f5", k) : "#141823");
      txt(g, ep, -w / 2 + 20, 0, 22, { w: k > 0.5 ? 600 : 400, color: k ? mix("#f1f3f5", "#0b0d12", k) : "#f1f3f5" });
      g.restore();
    });
  }
  a = o("tv.player", d.step >= 4, 450);
  if (a > 0) {
    g.globalAlpha = a;
    scene ??= paintScene();
    const e = since("tv.player", d.step >= 4);
    if (!STILL && st.app === "tv") busy = true; // the film only moves while the TV is the subject
    const p = STILL ? 1 : 0.5 - 0.5 * Math.cos((e / 16000) * Math.PI);
    g.save();
    g.beginPath();
    g.rect(0, 0, 1296, 736);
    g.clip();
    const sw = 1399.7,
      sh = 794.9;
    g.translate(-51.84 - 0.025 * sw * p + sw / 2, -29.44 + 0.01 * sh * p + sh / 2);
    g.scale(1 + 0.05 * p, 1 + 0.05 * p);
    g.translate(-sw / 2, -sh / 2);
    g.drawImage(scene, 0, 0, sw, sh);
    // a falling star, every 3.6 s
    const q = e < 800 ? -1 : ((e - 800) % 3600) / 3600;
    if (q >= 0 && q < 0.55) {
      const op = q < 0.12 ? q / 0.12 : 1 - (q - 0.12) / 0.43;
      const t = (q / 0.55) ** 1.6;
      g.save();
      g.globalAlpha = a * Math.max(0, op);
      g.translate(sw * 0.12 + 130 + 420 * t, sh * 0.12 + 1.5 + 190 * t);
      g.rotate((24 * Math.PI) / 180);
      const gr = g.createLinearGradient(-130, 0, 130, 0);
      gr.addColorStop(0, "rgba(255,255,255,0)");
      gr.addColorStop(0.85, "#fff");
      gr.addColorStop(1, "#fff");
      g.shadowColor = "#fff";
      g.shadowBlur = 6;
      g.fillStyle = gr;
      rr(g, -130, -1.5, 260, 3, 1.5);
      g.fill();
      g.restore();
    }
    g.restore();
    g.globalAlpha = a;
    g.save();
    g.shadowColor = "#000";
    g.shadowBlur = 6;
    g.shadowOffsetY = 2;
    txt(g, "Did you see that? Something’s falling.", 648, 566.5, 30, { w: 500, color: "#fff", align: "center" });
    g.shadowColor = "rgba(0,0,0,0.6)";
    g.shadowBlur = 10;
    txt(g, "Starfall · S1:E1 “Signal”", 60, 658.7, 22, { w: 600, color: "#f1f3f5" });
    g.restore();
    box(g, 60, 687, 1176, 5, 3, "rgba(255,255,255,0.3)");
    const prog = 0.02 + 0.58 * Math.min(1, STILL ? 1 : e / 40000);
    box(g, 60, 687, 1176 * prog, 5, 3, "#ff4f12");
  }
  g.globalAlpha = 1;
}

/* ---------- the module ---------- */

export function makeScreens(still) {
  STILL = still;
  const canvas = {};
  for (const [k, d] of Object.entries(DEVICES)) {
    canvas[k] = Object.assign(document.createElement("canvas"), {
      width: Math.round(d.screen[0] * SCALE[k]),
      height: Math.round(d.screen[1] * SCALE[k]),
    });
  }
  const paint = { phone: drawPhone, pc: drawPC, tv: drawTV };
  return {
    canvas,
    // Paint one screen; true while something on it is still moving.
    draw(name, st) {
      NOW = st.now;
      busy = false;
      const g = canvas[name].getContext("2d");
      g.setTransform(SCALE[name], 0, 0, SCALE[name], 0, 0);
      g.globalAlpha = 1;
      paint[name](g, st);
      return busy;
    },
    // How much of the phone is showing JARVIS's home (its sphere is drawn in 3D).
    heroWeight(now) {
      NOW = now;
      const v = fades.get("app.hero");
      return v ? level(v) : 1;
    },
  };
}
