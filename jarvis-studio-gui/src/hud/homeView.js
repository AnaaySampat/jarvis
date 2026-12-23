/* What the phone's home is showing, decided in one place: HudApp hands the answer to the
   conversation (PhoneHome), the bar (Composer) and the orb (HomeStage), so the three can't
   disagree about where the orb is. */

import { dialReach } from "./homeOrb/ring";

/** The chat as pairs: each request with its answer once there is one. A chat with no
 *  request yet (empty, or only the greeting) is no thread. */
export function chatThread(messages = []) {
  const thread = [];
  for (const m of messages) {
    if (m.role === "user") thread.push({ q: m, a: null });
    else if (m.role === "jarvis" && thread.length) thread[thread.length - 1].a = m;
  }
  return thread;
}

/** An answer that has something to show: words, a result card, or an end. */
export const answered = (a) => Boolean(a && (a.text?.trim() || a.actions?.length || a.finalized));

/**
 * - `hello`: the orb in the middle, with what JARVIS has to say
 * - `listening`: the orb is a wave, nothing else to look at
 * - `typing`: the ask box is open on an empty home: a small orb and things to say
 * - `working`: a task runs with no request in this chat (from the PC, a routine)
 * - `chat`: the conversation. With `rise` the orb stands above the bar in it, because
 *   JARVIS is listening or hasn't answered yet; without, it sits in the bar.
 */
export function homeView({ status = "idle", thread = [], resting = false, typing = false }) {
  const latest = thread[thread.length - 1];
  if (latest && !resting) {
    const waiting = status !== "idle" && status !== "speaking" && !answered(latest.a);
    return { name: "chat", rise: status === "listening" || waiting };
  }
  if (status === "listening") return { name: "listening" };
  if (status !== "idle") return { name: "working" };
  return { name: typing ? "typing" : "hello" };
}

/* ── where the orb goes ── */
export const DOCKED_R = 19;
/** Room beside the orb: the ring's marks, or only the orb's dust. */
const MARKS = 1.28;
const DUST = 1.06;
const MIN_R = 34;

const MOODS = {
  hello: { max: 108, listen: 0, spin: 1, gain: 1 },
  listening: { max: 124, listen: 1, spin: 1.2, gain: 1 },
  typing: { max: 62, listen: 0, spin: 1, gain: 1 },
  working: { max: 84, listen: 0, spin: 2.4, gain: 1.1 },
};

/** The orb's place for a box on the home, in px from the home's corner; null when the box
 *  is too small for an orb (it then goes to the bar, or away). With a ring it also leaves
 *  the ring's times their room above and below (dialReach). */
export function placeIn(box, mood, ring) {
  const m = MOODS[mood] || MOODS.hello;
  let r = Math.min(
    m.max,
    box.width / 2 / (ring ? MARKS : DUST),
    box.height / 2 / (ring ? MARKS : DUST),
  );
  if (ring) while (r >= MIN_R && dialReach(r) > box.height / 2) r -= 0.5;
  if (r < MIN_R) return null;
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
    r: Math.round(r * 10) / 10,
    listen: m.listen,
    spin: m.spin,
    gain: m.gain,
  };
}
