/* ring.js — the ring round the orb, as plain numbers for Dial.jsx to draw. Idle it is a clock
   face: where now is, and what the next twelve hours hold. During a task it is the steps.
   Its own units: the orb's radius is 100, 0 degrees is at the top, clockwise. */

const HOURS_12 = 12 * 3600_000;
const LABEL_PX = 14;
const EDGE_PX = 6; // labels keep this far from the sides of the screen
const f = (n) => Math.round(n * 10) / 10 || 0; // never "-0"
const turn = (d) => ((d % 360) + 360) % 360;

export function polar(deg, r) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [f(r * Math.cos(a)), f(r * Math.sin(a))];
}
const stroke = (deg, from, to) => `M${polar(deg, from).join(" ")}L${polar(deg, to).join(" ")}`;
const arc = (a, b, r) =>
  `M${polar(a, r).join(" ")}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${polar(b, r).join(" ")}`;

/** Where a moment is on a clock face, in the phone's own time zone. */
export function clockDeg(ms) {
  const d = new Date(ms);
  return ((d.getHours() % 12) + d.getMinutes() / 60) * 30;
}

/** How wide a label gets, in ems of the wide Archivo. A little too much is safe. */
const ems = (text) =>
  [...text].reduce((w, c) => w + (/\d/.test(c) ? 0.66 : /[:.\s]/.test(c) ? 0.32 : 0.8), 0);

/** On a clock face that ends in twelve hours, "6:00 PM" says nothing "6:00" doesn't. */
const short = (time) => String(time ?? "").replace(/\s*[ap]\.?\s?m\.?$/i, "");

/** Does a box (centre, size) come within `pad` of a point? */
const near = (box, [x, y], pad) =>
  Math.abs(x - box.x) < box.w / 2 + pad && Math.abs(y - box.y) < box.h / 2 + pad;
const cross = (a, b, pad) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + pad && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + pad;

/** `r`: the orb's radius in CSS px; `left` and `right`: the room beside its centre. */
function placeLabels(events, solid, { r, left, right }) {
  const px = 100 / r; // one CSS pixel in ring units
  const h = LABEL_PX * px,
    low = dialReach(r) * px, // under this the page has its words
    set = [];
  for (const e of events) {
    if (!e.time) continue;
    const w = ems(e.time) * h;
    const [ax, ay] = polar(e.deg, 131);
    const middle = Math.abs(ax) < 20;
    const lo = (EDGE_PX - left) * px + w / 2,
      hi = (right - EDGE_PX) * px - w / 2;
    if (lo > hi) continue;
    const x = Math.min(hi, Math.max(lo, middle ? ax : ax + (Math.sign(ax) * w) / 2));
    const y = ay > 60 ? ay + 0.45 * h : ay;
    // At the sides a label may have to go past its mark. It moves up or down until it's clear
    // of everything, as little as it can; one with no room is left out and keeps its dot.
    const out = y < -1 ? -1 : 1;
    for (let n = 0; n <= 24; n++) {
      const dy = (n % 2 ? out : -out) * Math.ceil(n / 2) * 2.5 * px;
      const box = { x, y: y + dy, w, h: h * 0.8 };
      const taken =
        Math.abs(box.y) + h / 2 > low ||
        solid.some((s) => near(box, s.at, s.pad)) ||
        set.some((b) => cross(box, b, 5 * px));
      if (taken) continue;
      // Beside someone else's mark it would give that one the wrong time.
      const far = ([dx, dy]) => Math.hypot(dx - box.x, dy - box.y);
      const own = far(polar(e.deg, 118.5));
      if (events.some((o) => o !== e && far(polar(o.deg, 118.5)) < own)) continue;
      set.push({ ...box, text: e.time });
      break;
    }
  }
  return set.map(({ x, y, text }) => ({ x: f(x), y: f(y + 0.35 * h), size: f(h), text }));
}

/** The next twelve hours. `room`: r (px), left and right of the centre (px). */
export function dayRing({ now, events = [] }, room) {
  const at = clockDeg(now);
  const ahead = events
    // On a clock face the last minutes before twelve hours lie on the mark for now.
    .filter((e) => e.at > now && e.at - now < HOURS_12 - 10 * 60_000)
    .map((e) => ({ deg: clockDeg(e.at), time: short(e.time) }))
    .filter(
      (e, i, all) => all.findIndex((o) => Math.abs(turn(o.deg - e.deg + 180) - 180) < 2) === i,
    );
  const lit = ahead.length ? turn(ahead[0].deg - at) : 0;
  const minutes = [],
    hours = [],
    until = [],
    solid = [];
  for (let i = 0; i < 60; i++) {
    const g = i * 6,
      hour = i % 5 === 0,
      from = turn(g - at);
    if (from < 1 || from > 359) continue;
    const to = hour ? 122 : 119;
    (from < lit ? until : hour ? hours : minutes).push(stroke(g, 115, to));
    solid.push({ at: polar(g, to), pad: 3 }, { at: polar(g, 115), pad: 3 });
  }
  for (const r of [109, 115, 121, 126]) solid.push({ at: polar(at, r), pad: 3 });
  const dots = ahead.map((e) => polar(e.deg, 118.5));
  solid.push(...dots.map((d) => ({ at: d, pad: 6.5 })));
  return {
    kind: "day",
    minutes: minutes.join(""),
    hours: hours.join(""),
    until: until.join(""),
    now: stroke(at, 109, 126),
    dots,
    labels: room?.r > 0 ? placeLabels(ahead, solid, room) : [],
  };
}

/** The steps of a task. With a known total, one arc for each. Without one, tally marks at the
 *  top, one for each finished step and one for the step I'm on: strokes and not arcs, bunched
 *  and never a whole circle, so nothing about them says how much is left. */
export function stepRing({ done = 0, total = null, running = false }) {
  if (total > 0) {
    const did = Math.min(done, total);
    if (total > 60) {
      // Too many to tell apart: one line, as long as what's done.
      const end = 4 + (352 * did) / total;
      return {
        kind: "arcs",
        done: did ? arc(4, end, 118) : "",
        todo: did < total ? arc(did ? end + 4 : 4, 356, 118) : "",
        now: "",
      };
    }
    const seg = 360 / total,
      gap = Math.min(8, 4 + seg * 0.06); // the round ends eat 3 degrees of it
    const piece = (i) => arc(i * seg + gap / 2, (i + 1) * seg - gap / 2, 118);
    const all = Array.from({ length: total }, (_, i) => piece(i));
    const on = running && did < total ? did : -1;
    return {
      kind: "arcs",
      done: all.slice(0, did).join(""),
      todo: all.filter((_, i) => i >= did && i !== on).join(""),
      now: on >= 0 ? all[on] : "",
    };
  }
  const shown = Math.min(Math.max(0, done), 120), // past that, more of them can't be told apart
    marks = shown + (running ? 1 : 0);
  const apart = Math.min(6, 300 / Math.max(1, marks - 1));
  const long = (i) => i % 5 === 4; // every fifth is longer, so they can be counted
  return {
    kind: "tally",
    done: Array.from({ length: shown }, (_, i) => stroke(i * apart, 114, long(i) ? 125 : 120)).join(
      "",
    ),
    now: running ? stroke(shown * apart, 111, 125) : "",
    spin: f(-((marks - 1) * apart) / 2) || 0, // the bunch stays centred on the top
    thin: apart < 4,
  };
}

/** The ring for a dial model, or null when there's nothing to draw. */
export function ringFor(model, room) {
  if (model?.kind === "day") return dayRing(model, room);
  if (model?.kind !== "steps") return null;
  return model.total > 0 || model.done > 0 || model.running ? stepRing(model) : null;
}

/** How far from the orb's centre the day's ring and its labels can reach, in CSS px. */
export const dialReach = (r) => Math.ceil(1.31 * r + 1.1 * LABEL_PX);
