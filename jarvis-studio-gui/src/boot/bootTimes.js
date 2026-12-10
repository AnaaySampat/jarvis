/* bootTimes.js — what startup measured, for the boot screen's systems check. main.jsx
   records how long the Rust core took to load before React rendered; nothing here is
   estimated or invented, so a row only says "online" when it was. */

export const bootTimes = {
  /** Milliseconds from the bundle starting to the core being ready, or null. */
  coreMs: null,
};
