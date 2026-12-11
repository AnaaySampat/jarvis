/* usePet.js — Blip's effects: the clocks and timers. What it looks like, what mood it is
   in and what it does next are the core's answers (pet.ts → core/src/pet.rs); this keeps
   time, watches the connection and the replies, and plays acts for as long as they last. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  nextAct,
  petEnabled,
  petIdentity,
  petMood,
  petReact,
  petSeed,
  replyOutcome,
  subscribePet,
} from "./pet";

const TICK_MS = 2000;
const TAP_WINDOW_MS = 3000;

/** Whether Blip is switched on (Customize ▸ Companion). */
export function usePetEnabled() {
  return useSyncExternalStore(subscribePet, petEnabled, petEnabled);
}

/** This install's Blip, dressed for today. */
export function usePetIdentity() {
  return useMemo(() => petIdentity(petSeed()), []);
}

const prefersStill = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function useOnline() {
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

function lastReply(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "jarvis" && m.finalized) return m;
  }
  return null;
}

/**
 * Blip's mood and act for the home screen. `status` is the HUD status, `messages` the
 * chat (only replies that finish while it's on screen count: a chat restored at launch
 * is old news), `paused` stops its timers while the home screen is covered.
 */
export function usePet({ status = "idle", messages = [], paused = false, booting = false }) {
  const identity = usePetIdentity();
  const online = useOnline();
  const [clock, setClock] = useState(() => ({ now: Date.now(), activeAt: Date.now() }));
  const [outcome, setOutcome] = useState(null); // { outcome, at }
  const [idleAct, setIdleAct] = useState(null);
  const [reaction, setReaction] = useState(null);
  const rng = useRef(null); // the idle-act generator's state, seeded on first use
  const taps = useRef([]);
  const reactionTimer = useRef(null);

  // A reply that finishes from now on (not one already there), and anything happening
  // at all: that counts as company, so it won't doze off on you. Recorded from a timer
  // callback, not the effect body, so a burst of changes is one re-render.
  const reply = lastReply(messages);
  const seenReply = useRef(reply?.id ?? null);
  useEffect(() => {
    const fresh = reply && reply.id !== seenReply.current ? reply : null;
    if (fresh) seenReply.current = fresh.id;
    const timer = setTimeout(() => {
      const at = Date.now();
      if (fresh) setOutcome({ outcome: replyOutcome(fresh), at });
      setClock({ now: at, activeAt: at });
    }, 0);
    return () => clearTimeout(timer);
  }, [reply, status, messages.length]);

  useEffect(() => {
    if (paused) return undefined;
    const timer = setInterval(() => setClock((c) => ({ ...c, now: Date.now() })), TICK_MS);
    return () => clearInterval(timer);
  }, [paused]);

  const mood = petMood({
    status,
    booting,
    online,
    outcome: outcome?.outcome ?? null,
    outcomeAgeMs: outcome ? Math.max(0, clock.now - outcome.at) : 0,
    idleMs: clock.now - clock.activeAt,
    hour: new Date(clock.now).getHours(),
  });

  // Idle acts: ask the core what's next, wait, play it, ask again.
  const personality = identity?.personality;
  useEffect(() => {
    if (paused || !personality || prefersStill()) return undefined;
    let timer = null;
    const plan = () => {
      rng.current ??= (petSeed() ^ 0x9e3779b9) >>> 0;
      const step = nextAct(personality, mood, rng.current);
      rng.current = step.rng;
      timer = setTimeout(() => {
        if (!step.act) return plan();
        setIdleAct(step.act);
        timer = setTimeout(() => {
          setIdleAct(null);
          plan();
        }, step.durationMs);
      }, step.delayMs);
    };
    plan();
    return () => {
      clearTimeout(timer);
      setIdleAct(null);
    };
  }, [mood, paused, personality]);

  useEffect(() => () => clearTimeout(reactionTimer.current), []);

  const touch = useCallback(
    (gesture) => {
      if (!personality) return;
      const at = Date.now();
      taps.current = [...taps.current.filter((t) => at - t < TAP_WINDOW_MS), at];
      const r = petReact(gesture, personality, mood, gesture === "tap" ? taps.current.length : 0);
      if (gesture === "hold") taps.current = [];
      setReaction(r.act);
      setClock({ now: at, activeAt: at });
      clearTimeout(reactionTimer.current);
      reactionTimer.current = setTimeout(() => setReaction(null), r.durationMs);
    },
    [mood, personality],
  );

  return {
    identity,
    mood,
    act: reaction ?? idleAct,
    onTap: () => touch("tap"),
    onHold: () => touch("hold"),
  };
}
