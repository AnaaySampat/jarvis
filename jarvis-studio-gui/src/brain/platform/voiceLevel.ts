/* voiceLevel.ts — how loud the user is right now, for the orb to move with. Whoever has the
 * microphone reports it (the WebView's recorder in stt.ts, the wake engine through
 * wakeword.ts); the orb reads it as it draws, outside React. For the eye only: when speech
 * has ended is decided from the levels themselves (stt.ts, WakePreRoll.kt). */

/** Older than this it says nothing about now: the wake engine is asked every 140 ms. */
const FRESH_MS = 500;
/** No room is quieter than this, or a whisper in a silent one would be a shout. */
const QUIETEST = 0.003;

let level = 0;
let at = -Infinity;

/** A level (RMS, 0..1) against the room's, as 0..1: twice the room is clearly someone, and
 *  about ten times is as loud as it gets. Even steps in loudness, as an ear has them. */
export function loudness(rms: number, room: number): number {
  const times = Math.log2(Math.max(rms, 1e-6) / Math.max(room, QUIETEST));
  return Math.min(1, Math.max(0, (times - 0.5) / 2.8)) ** 0.7;
}

export function noteVoice(rms: number, room: number, now = performance.now()): void {
  if (!Number.isFinite(rms) || !Number.isFinite(room)) return;
  level = loudness(rms, room);
  at = now;
}

/** 0 (quiet) to 1, or null when no microphone says. */
export function voiceLevel(now = performance.now()): number | null {
  return now - at > FRESH_MS ? null : level;
}
