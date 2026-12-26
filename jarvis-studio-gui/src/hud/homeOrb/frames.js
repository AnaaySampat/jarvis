/** Asleep until just before a 30-a-second frame is due (33 ms). Asking for every refresh in
 *  between, only to skip it, kept the phone drawing the whole page 90 times a second
 *  (2026-12-26). */
const WAIT_MS = 24;

/** One frame is asked for at a time, about 30 a second. */
export function frames(draw) {
  let raf = 0,
    wait = 0;
  const ask = () => {
    wait = 0;
    raf = requestAnimationFrame((ts) => {
      raf = 0;
      draw(ts);
    });
  };
  return {
    asked: () => Boolean(raf || wait),
    /** On the very next refresh. */
    now: ask,
    /** After a frame, or one that came too soon. */
    next(soon) {
      if (soon) ask();
      else wait = setTimeout(ask, WAIT_MS);
    },
    stop() {
      cancelAnimationFrame(raf);
      clearTimeout(wait);
      raf = wait = 0;
    },
  };
}
