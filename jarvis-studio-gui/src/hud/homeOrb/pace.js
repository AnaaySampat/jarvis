/* pace.js — makes the orb cheaper on a phone that can't keep up with it. It only ever goes
   down: going back up would put it straight back where it couldn't keep up, over and over. */

/** From the drawing as designed to the least that still looks like it. `density` is canvas
 *  pixels per CSS pixel, `half` draws every other strand, `dust` is the share of the points,
 *  `coarse` joins every second point of a strand. `smooth` is antialiasing: on the GPU this
 *  was measured on (Intel) it was two thirds of the cost of a frame, so it goes first. */
export const LEVELS = [
  { smooth: true, density: 2, half: false, dust: 1, coarse: false },
  { smooth: false, density: 3, half: false, dust: 1, coarse: false },
  { smooth: false, density: 2, half: true, dust: 0.5, coarse: false },
  { smooth: false, density: 1.5, half: true, dust: 0.35, coarse: true },
];

/** On fine pixels the second level looks the same as the first (a strand is a third of a CSS
 *  pixel, its steps too small to see) for about a third of the work, so it starts there. */
export const startLevel = (dpr) => (dpr >= 2.5 ? 1 : 0);

const WARM_UP_MS = 1000; // the app itself is busy right after a start or a return
const WINDOW_MS = 1500;
// Drawing every second or third refresh gives 33 ms at 60, 90 and 120 Hz. Above 42 more than
// half of the frames came a refresh late.
const SLOW_MS = 42;
const HOPELESS_MS = 90;
const SPIKE_MS = 200; // one long stall is something else in the app, not the orb

export function createPace(start = 0) {
  const lowest = LEVELS.length - 1;
  let level = start,
    warm = 0,
    sum = 0,
    count = 0,
    slow = 0;
  const fresh = () => {
    warm = WARM_UP_MS;
    sum = count = slow = 0;
  };
  fresh();
  return {
    get level() {
      return level;
    },
    /** After a pause: what came before says nothing about now. */
    rest: fresh,
    /** One drawn frame took `ms` since the one before it. True when the level changed. */
    frame(ms) {
      if (level === lowest) return false;
      if (warm > 0) {
        warm -= ms;
        return false;
      }
      sum += Math.min(ms, SPIKE_MS);
      count++;
      if (sum < WINDOW_MS) return false;
      const mean = sum / count;
      sum = count = 0;
      slow = mean > SLOW_MS ? slow + 1 : 0;
      if (slow < 2) return false; // two windows in a row, so a busy second doesn't count
      level = Math.min(lowest, level + (mean > HOPELESS_MS ? 2 : 1));
      fresh();
      return true;
    },
  };
}
