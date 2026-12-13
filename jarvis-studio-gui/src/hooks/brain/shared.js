/* Tiny values more than one brain hook needs. */

/** An id unique enough for a warning, a HUD command or a chat bubble. */
export const uid = () => `${Date.now()}_${Math.floor(performance.now() * 1000) % 100000}`;

// How long a command from the PC waits for a turn in progress (the PC gives up at 45 s).
// WhatsApp commands on the phone wait the same.
export const PC_COMMAND_WAIT_MS = 30_000;

// What a request that comes while JARVIS is still working on the last one is told, typed
// or spoken: it is dropped, never queued. A switch that leaves the screen alone runs
// alongside instead (brain runsAlongside, useChatTurns).
export const BUSY_WARNING = "Still working on your last request — STOP cancels it.";

// How long a new request waits for the turn whose reply it cut short (by stopping the
// reading of it) to let go. Stopping speech resolves at once; this only bounds a native
// call still out.
export const SPEECH_STOP_WAIT_MS = 1_500;

// The longest a reply waits to be read while a "Hey Jarvis" command heard during its turn
// is recorded: the native capture's own ceiling (WakePreRoll.kt CommandCapture, 15 s).
export const WAKE_CAPTURE_WAIT_MS = 16_000;

// How long STOP waits for a stopped turn to wind down before the chat lets go of it.
// STOP aborts the model call in flight, so this is only reached when a native call or a
// tool's own request is still out; that turn can't start anything new (its signal stays
// aborted), and its late answer is dropped.
export const STOP_GRACE_MS = 1_500;

/** `work`'s outcome, or `{ stopped: true }` when `signal` aborted and `work` hadn't settled
 *  `graceMs` later. A settle after an abort still counts: the turn said what it stopped. */
export function settleOrStop(work, signal, graceMs = STOP_GRACE_MS) {
  return new Promise((resolve, reject) => {
    let timer;
    const onAbort = () => {
      timer = setTimeout(() => resolve({ stopped: true }), graceMs);
    };
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        done();
        resolve({ value });
      },
      (error) => {
        done();
        reject(error);
      },
    );
  });
}

/** `fn`, run once after the current synchronous step however many times it is asked for in
 *  it. A turn saves its workflow just before each tool runs; the Tasks sheet re-reading the
 *  whole journal inside that save held the tool back, and a burst of saves read it each
 *  time. `cancel` drops a pending run (an unmounted listener). */
export function coalesced(fn) {
  let queued = false;
  let cancelled = false;
  const run = () => {
    if (queued || cancelled) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!cancelled) fn();
    });
  };
  run.cancel = () => {
    cancelled = true;
  };
  return run;
}
