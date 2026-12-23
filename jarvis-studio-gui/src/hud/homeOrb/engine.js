/* engine.js — draws the home's orb and moves it: silk strands and dust on a sphere, in the
   user's accent and the colour beside it. Plain JS, so nothing here waits for React.

   The canvas is only as big as the orb needs and is carried around by a transform; the ring
   and the light move with it, in the same frame. It asks for the next frame only while
   something changes: docked, paused, hidden or under prefers-reduced-motion it holds still.
   Until WebGL is there, and whenever it isn't, the CSS ball stands in (data-live). */

import { voiceLevel } from "../../brain/platform/voiceLevel";
import { compileLater, mountGL } from "../gl";
import { orbColours } from "./colour";
import { makeDust, makeLines } from "./geometry";
import { createPace, LEVELS, startLevel } from "./pace";
import { DUST_FRAG, DUST_VERT, LINE_FRAG, LINE_VERT, LOOP_SECONDS, UNIFORMS } from "./shaders";

/** Smaller than this the orb is the button in the bar, and holds still there. */
export const DOCKED_R = 34;
/** The orb in its picture for the bar: as big as it is docked there (homeView.js). */
const STILL_R = 19;

const FRAME_MIN_S = 0.03; // about 30 frames a second, whatever the screen's own rate
const EASE = 7;
const REACH = 1.5; // the outermost dust, in radii
// Strands are one canvas pixel wide, so their light falls with the density. The design was
// approved at two pixels per CSS pixel; this keeps that brightness at any other.
const DESIGN_DENSITY = 2;
const THIN_LINES = 1.2; // without antialiasing a slanted strand covers less
const NEAR = { x: 0.2, y: 0.2, r: 0.2, listen: 0.004, spin: 0.01, gain: 0.004 };
/** The wave when no microphone says how loud it is. */
const SOME_VOICE = 0.22;
/** It rises with a word almost at once, and sinks slower than the word ends. */
const RISE = 24,
  SINK = 6;
const HIDDEN = { x: 0, y: 0, r: 0, listen: 0, spin: 1, gain: 1 };

// How fast this device turned out to be. Kept while the app runs, not longer: a phone that
// was busy or hot today shouldn't have the thinner orb for good.
let devicePace = null;
const geometry = { lines: null, dust: null }; // the same numbers for every context

export function createHomeOrb({
  root,
  holder,
  glow,
  dial,
  ball,
  place,
  accent,
  paused = false,
  onStill,
  pace = (devicePace ??= createPace(startLevel(window.devicePixelRatio || 1))),
}) {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let aim = { ...HIDDEN, ...place },
    now = { ...aim },
    colours = orbColours(accent),
    clock = 3,
    angle = 0.28,
    voice = SOME_VOICE,
    raf = 0,
    last = 0,
    side = 0, // of the canvas, in CSS pixels
    painted = false, // the page has been on screen once
    seen = Boolean(place),
    mounted = null, // null: not tried yet; false: no WebGL here
    old = null, // the canvas on show while a cheaper one is being made
    make = null, // the two programs, while the driver is still building them
    kit = null;

  const written = new WeakMap();
  /** Writes a style only when it's new: an idle orb must not make the page restyle. */
  function style(el, prop, value) {
    if (!el) return;
    const key = written.get(el) ?? {};
    if (key[prop] === value) return;
    key[prop] = value;
    written.set(el, key);
    el.style[prop] = value;
  }

  function carry() {
    const at = `translate(${now.x.toFixed(2)}px, ${now.y.toFixed(2)}px)`;
    style(dial, "transform", `${at} scale(${(now.r / 100).toFixed(4)})`);
    style(ball, "transform", `${at} scale(${(now.r / 100).toFixed(4)})`);
    style(glow, "transform", `${at} scale(${(Math.max(now.r, 58) / 26).toFixed(4)})`);
    // An orb that goes away takes its light with it.
    const lit = Math.min(1, now.r / 19) * Math.min(1, 0.55 + now.r / 220);
    style(glow, "opacity", lit.toFixed(3));
  }

  // ── WebGL ─────────────────────────────────────────────────────────────────
  function begin() {
    if (mounted === null) {
      mounted = mountGL(holder, "ho-canvas", { antialias: LEVELS[pace.level].smooth }) ?? false;
      if (!mounted) {
        drop();
        mounted = false;
        return;
      }
      mounted.canvas.addEventListener("webglcontextlost", onLost);
      mounted.canvas.addEventListener("webglcontextrestored", onRestored);
    }
    const { gl } = mounted;
    const at = { aV: 0, aS: 1 };
    make = [compileLater(gl, LINE_VERT, LINE_FRAG, at), compileLater(gl, DUST_VERT, DUST_FRAG, at)];
  }

  function finish() {
    const { gl } = mounted;
    if (gl.isContextLost()) {
      make = null; // webglcontextrestored starts it again
      return;
    }
    // One of them a frame, while the driver works on the programs.
    if (!geometry.lines) geometry.lines = makeLines();
    else if (!geometry.dust) geometry.dust = makeDust();
    if (!geometry.dust) return;
    const built = make.map((ready) => ready());
    if (!built.every(Boolean)) return;
    make = null;
    const fill = (target, data) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    };
    const { lines, dust } = geometry;
    kit = {
      programs: built.map((p) => ({
        p,
        u: Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(p, n)])),
      })),
      lines: fill(gl.ARRAY_BUFFER, lines.verts),
      dust: fill(gl.ARRAY_BUFFER, dust.pts),
      fine: fill(gl.ELEMENT_ARRAY_BUFFER, lines.fine.index),
      coarse: fill(gl.ELEMENT_ARRAY_BUFFER, lines.coarse.index),
      smooth: gl.getContextAttributes()?.antialias !== false,
    };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE); // additive: where strands cross, they glow
    gl.clearColor(0, 0, 0, 0);
    gl.enableVertexAttribArray(0);
  }

  function giveUp(err) {
    console.warn("[home orb] WebGL setup failed:", err);
    drop();
    mounted = false;
  }

  function release(one) {
    if (!one) return;
    one.canvas.removeEventListener("webglcontextlost", onLost);
    one.canvas.removeEventListener("webglcontextrestored", onRestored);
    one.dispose();
  }

  function drop() {
    release(mounted);
    release(old);
    mounted = old = make = kit = null;
    side = 0;
    delete root.dataset.live;
  }

  /** Antialiasing belongs to the context, so doing without it takes a new one. The last picture
   *  stays up until the new canvas has drawn. */
  function remake() {
    old = mounted;
    mounted = make = kit = null;
    side = 0;
  }

  function onLost(e) {
    if (e.target !== mounted?.canvas) return; // the one on its way out
    e.preventDefault(); // lets the context come back (Android drops it in the background)
    make = kit = null;
    delete root.dataset.live;
  }
  function onRestored() {
    wake(); // `mounted` without `kit`: the next frame builds it again
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  function draw(settled) {
    const { gl, canvas } = mounted;
    style(holder, "visibility", now.r < 1 ? "hidden" : "visible");
    root.dataset.live = "";
    if (now.r < 1) return;
    const level = LEVELS[pace.level];
    const dpr = window.devicePixelRatio || 1;
    // Some phones refuse antialiasing; without it only finer pixels keep the strands smooth.
    const density = Math.min(dpr, level.smooth && !kit.smooth ? 3 : level.density);

    // Room for the whole move, so the canvas isn't made anew on every frame of it.
    const need = Math.ceil(2 * REACH * Math.max(now.r, aim.r)) + 8;
    if (need > side || (settled && need < side)) side = need;
    const px = Math.round(side * density);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = canvas.height = px;
      gl.viewport(0, 0, px, px);
    }
    style(canvas, "width", `${side}px`);
    style(canvas, "height", `${side}px`);
    // The canvas lands on whole screen pixels (or it blurs); the rest is moved inside it.
    const snap = (v) => Math.round((v - side / 2) * dpr) / dpr;
    const left = snap(now.x),
      top = snap(now.y);
    style(holder, "transform", `translate(${left}px, ${top}px)`);

    const small = now.r < DOCKED_R;
    const half = level.half || small,
      // A wave has twelve bends round the orb; coarse strands would show corners there.
      joined = small || (level.coarse && now.listen === 0) ? "coarse" : "fine",
      share = small ? Math.min(0.5, level.dust) : level.dust;
    const { lines, dust } = geometry;
    const fine = Math.min(1, now.r / 100);
    gl.clear(gl.COLOR_BUFFER_BIT);
    kit.programs.forEach(({ p, u }, i) => {
      gl.useProgram(p);
      gl.uniform2f(u.uRes, side, side);
      gl.uniform2f(u.uC, now.x - left, now.y - top);
      gl.uniform1f(u.uR, now.r);
      gl.uniform1f(u.uT, clock);
      gl.uniform1f(u.uListen, now.listen);
      gl.uniform1f(u.uVoice, voice);
      gl.uniform1f(u.uAngle, angle);
      gl.uniform1f(u.uDpr, density);
      gl.uniform1f(u.uFine, fine);
      gl.uniform3fv(u.uA, colours[0]);
      gl.uniform3fv(u.uB, colours[1]);
      const gain = now.gain * (0.2 + 0.8 * fine) * (1 + 0.3 * now.listen * voice);
      if (i === 0) {
        // Fewer or thinner strands, each brighter: the silk keeps its light.
        const makeUp = (half ? lines.thin : 1) * (kit.smooth ? 1 : THIN_LINES);
        gl.uniform1f(u.uGain, (gain * 1.25 * density * makeUp) / DESIGN_DENSITY);
        gl.bindBuffer(gl.ARRAY_BUFFER, kit.lines);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, kit[joined]);
        gl.disableVertexAttribArray(1);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
        const list = lines[joined];
        gl.drawElements(gl.LINES, half ? list.half : list.index.length, gl.UNSIGNED_SHORT, 0);
      } else {
        gl.uniform1f(u.uGain, gain / Math.sqrt(share));
        gl.bindBuffer(gl.ARRAY_BUFFER, kit.dust);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
        gl.drawArrays(gl.POINTS, 0, Math.round(dust.count * share));
      }
    });
  }

  /** The orb as the button it is in the bar, as a picture, for the pages that cover the home:
   *  there it holds still anyway, and one WebGL view is enough. Taken as the home goes under,
   *  once for each colour. */
  let stillOf = "";
  function takeStill() {
    const key = colours.flat().join();
    if (!onStill || !kit || stillOf === key || mounted.gl.isContextLost()) return;
    const was = { now, aim };
    const size = Math.round(48 * Math.min(3, window.devicePixelRatio || 1));
    try {
      now = aim = { x: 0, y: 0, r: STILL_R, listen: 0, spin: 1, gain: 1 };
      side = 0;
      draw(true);
      const shot = document.createElement("canvas");
      shot.width = shot.height = size;
      // The canvas is wider than the button: the dust round the orb has room in it.
      const share = (48 / side) * mounted.canvas.width,
        from = (mounted.canvas.width - share) / 2;
      shot.getContext("2d").drawImage(mounted.canvas, from, from, share, share, 0, 0, size, size);
      onStill(shot.toDataURL("image/png"));
      stillOf = key;
    } catch (err) {
      console.warn("[home orb] no still:", err); // the bar has its plain ball
    } finally {
      ({ now, aim } = was);
      side = 0;
      draw(true);
    }
  }

  // ── Time ──────────────────────────────────────────────────────────────────
  const isStill = () => Boolean(still?.matches);
  const canRun = () => !paused && !document.hidden;

  /** One step towards `aim`; true once it's there. */
  function step(dt) {
    const k = isStill() ? 1 : 1 - Math.exp(-dt * EASE);
    let there = true;
    for (const n in NEAR) {
      now[n] += (aim[n] - now[n]) * k;
      if (Math.abs(aim[n] - now[n]) > NEAR[n]) there = false;
    }
    if (there) now = { ...aim };
    if (!isStill()) {
      clock = (clock + dt * now.spin) % LOOP_SECONDS;
      angle += dt * 0.05 * now.spin * (now.spin > 1.5 ? 6 : 1);
      const heard = now.listen > 0 ? (voiceLevel() ?? SOME_VOICE) : SOME_VOICE;
      voice += (heard - voice) * (1 - Math.exp(-dt * (heard > voice ? RISE : SINK)));
    }
    // Listening turns the orb upright. Without this it would first unwind every turn it ever made.
    if (now.listen === 0 || now.listen === 1) angle = Math.atan2(Math.sin(angle), Math.cos(angle));
    return there;
  }

  function frame(ts) {
    raf = 0;
    if (!canRun()) return;
    const ms = last ? ts - last : 0;
    if (last && ms < FRAME_MIN_S * 1000) {
      raf = requestAnimationFrame(frame);
      return;
    }
    last = ts;
    const settled = step(Math.min(0.08, ms / 1000));
    carry();
    if (!painted) {
      painted = true; // the page's own first paint doesn't wait for WebGL
    } else if (mounted !== false && !kit && !mounted?.gl.isContextLost()) {
      try {
        if (make) finish();
        else begin();
      } catch (err) {
        giveUp(err);
      }
    }
    if (kit) {
      const slower = ms > 0 && pace.frame(ms);
      draw(settled);
      release(old);
      old = null;
      if (slower && kit.smooth && !LEVELS[pace.level].smooth) remake();
    }
    const building = mounted !== false && !kit && !mounted?.gl.isContextLost();
    const alive = Boolean(kit) && !isStill() && aim.r >= DOCKED_R;
    if (!settled || building || alive) raf = requestAnimationFrame(frame);
  }

  function wake() {
    if (raf || !canRun()) return;
    last = 0;
    pace.rest();
    raf = requestAnimationFrame(frame);
  }
  const onVisible = () => {
    if (!document.hidden) wake();
    else {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  document.addEventListener("visibilitychange", onVisible);
  still?.addEventListener?.("change", wake);
  window.addEventListener("resize", wake); // a new pixel density comes with one
  carry();
  wake();

  return {
    to(next, instant) {
      aim = { ...HIDDEN, ...next };
      // From nowhere there's nothing to move from: it's simply there.
      if (instant || !seen) {
        now = { ...aim };
        if (canRun() || !kit) carry(); // while paused the picture stays whole, where it was
        if (kit && canRun()) draw(true);
      }
      seen = seen || Boolean(next);
      wake();
    },
    paint(hex) {
      colours = orbColours(hex);
      if (paused) takeStill(); // chosen on a page over the home: its bar shows it too
      wake();
    },
    pause(yes) {
      paused = yes;
      if (!yes) return wake();
      takeStill();
      cancelAnimationFrame(raf);
      raf = 0;
    },
    dispose() {
      cancelAnimationFrame(raf);
      raf = 0;
      paused = true;
      document.removeEventListener("visibilitychange", onVisible);
      still?.removeEventListener?.("change", wake);
      window.removeEventListener("resize", wake);
      drop();
    },
  };
}
