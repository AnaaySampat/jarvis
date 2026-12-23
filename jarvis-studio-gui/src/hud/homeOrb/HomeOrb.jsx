/* HomeOrb.jsx — the orb of the phone's home, with the ring round it and the light it throws.
   A layer that fills its parent and takes no touches; the page says where the orb is and what
   it's doing, and it eases there. engine.js draws and moves it, outside React.

   place   { x, y, r, listen, spin, gain }, CSS px in this layer. Under r 34 it is docked:
           it holds still once it's there.
   dial    { kind: "day", now, events } | { kind: "steps", done, total, running } | null
   onLight gets the orb's second colour, for whatever else the page lights with it. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cssRgb, orbColours } from "./colour";
import Dial from "./Dial";
import { createHomeOrb } from "./engine";
import Grain from "./Grain";
import "./homeOrb.css";

export default function HomeOrb({
  place,
  instant = false,
  accent,
  paused = false,
  dial = null,
  onLight,
}) {
  const root = useRef(null),
    holder = useRef(null),
    glow = useRef(null),
    ring = useRef(null),
    ball = useRef(null),
    engine = useRef(null);
  const [width, setWidth] = useState(0);
  const { x = 0, y = 0, r = 0, listen = 0, spin = 1, gain = 1 } = place ?? {};
  const placed = Boolean(place);
  const light = cssRgb(orbColours(accent)[1]);

  // What a new engine starts from. Declared first, so it's current when one is made.
  const first = useRef(null);
  useLayoutEffect(() => {
    first.current = { place: placed ? { x, y, r, listen, spin, gain } : null, accent, paused };
  });

  useLayoutEffect(() => {
    const made = createHomeOrb({
      root: root.current,
      holder: holder.current,
      glow: glow.current,
      dial: ring.current,
      ball: ball.current,
      ...first.current,
      onStill: (url) => document.documentElement.style.setProperty("--orb-still", `url("${url}")`),
    });
    engine.current = made;
    return () => {
      engine.current = null;
      made.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    if (placed) engine.current?.to({ x, y, r, listen, spin, gain }, instant);
  }, [placed, x, y, r, listen, spin, gain, instant]);
  useEffect(() => engine.current?.paint(accent), [accent]);
  useEffect(() => engine.current?.pause(paused), [paused]);

  const tell = useRef(onLight);
  useEffect(() => {
    tell.current = onLight;
  });
  useEffect(() => tell.current?.(light), [light]);

  // The ring's labels must stay on the screen, so it needs to know how wide that is.
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(root.current);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      ref={root}
      className="ho"
      data-paused={paused ? "" : undefined}
      style={{ "--ho-accent": accent, "--ho-light": light }}
      aria-hidden="true"
    >
      <div ref={glow} className="ho-glow" />
      <Grain />
      <Dial ref={ring} model={dial} x={x} r={r} width={width} />
      <div ref={ball} className="ho-ball" />
      <div ref={holder} className="ho-gl" />
    </div>
  );
}
