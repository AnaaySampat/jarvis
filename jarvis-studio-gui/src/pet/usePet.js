/* usePet.js — Blip's effects: the clocks and timers. What it looks like, what mood it is
   in and what it does next are the core's answers (pet.ts → core/src/pet.rs); this keeps
   time, watches the connection and the replies, and plays acts for as long as they last. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { companionConfig } from "../brain/platform";
import {
  nextAct,
  petEnabled,
  petIdentity,
  petMood,
  petReact,
  petSeed,
  petSignals,
  replyOutcome,
  subscribePet,
} from "./pet";

const TICK_MS = 2000;
const TAP_WINDOW_MS = 3000;
// How long the words a tap shows stay up, unless a button in them is used first.
const SAY_MS = 9000;
// Floating redraws the screen on every frame: about two of the phone's cores for a home that
// is otherwise still (measured 2026-12-23). So with nothing going on Blip holds still after this.
const REST_AFTER_MS = 10_000;
const BUSY_MOODS = new Set(["booting", "listening", "thinking", "working", "speaking"]);

/** Whether Blip is switched on (Appearance ▸ Blip). */
export function usePetEnabled() {
  return useSyncExternalStore(subscribePet, petEnabled, petEnabled);
}

/** This install's Blip, dressed for today. */
export function usePetIdentity() {
  return useMemo(() => petIdentity(petSeed()), []);
}

/** Tells the native side whether Blip shows and how it looks, so the copy beside the STOP
 *  during a phone task (CompanionOverlay.kt) is the same Blip. `eye` is the accent colour
 *  (`#rrggbb`); anything else falls back to the default cyan there. */
export function useCompanionSync(eye, on = true) {
  const enabled = usePetEnabled();
  const identity = usePetIdentity();
  const shell = identity?.shell ?? "pearl";
  useEffect(() => {
    if (on) void companionConfig(enabled, shell, typeof eye === "string" ? eye : "");
  }, [on, enabled, shell, eye]);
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
 * is old news), `paused` stops its timers while the home screen is covered. `facts` feed
 * its status light and privacy indicator (pet.ts SignalFacts); `facts.modelsRestMs` may
 * be a function, read on each tick, since a rest runs out on its own.
 */
export function usePet({
  status = "idle",
  messages = [],
  paused = false,
  booting = false,
  facts = null,
}) {
  const identity = usePetIdentity();
  const online = useOnline();
  const [clock, setClock] = useState(() => ({ now: Date.now(), activeAt: Date.now() }));
  const [outcome, setOutcome] = useState(null); // { outcome, at }
  const [idleAct, setIdleAct] = useState(null);
  const [reaction, setReaction] = useState(null);
  const rng = useRef(null); // the idle-act generator's state, seeded on first use
  const taps = useRef([]);
  const reactionTimer = useRef(null);
  const [saying, setSaying] = useState(false);
  const sayTimer = useRef(null);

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

  const idleMs = clock.now - clock.activeAt;
  const mood = petMood({
    status,
    booting,
    online,
    outcome: outcome?.outcome ?? null,
    outcomeAgeMs: outcome ? Math.max(0, clock.now - outcome.at) : 0,
    idleMs,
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

  useEffect(
    () => () => {
      clearTimeout(reactionTimer.current);
      clearTimeout(sayTimer.current);
    },
    [],
  );

  // The status light and privacy indicator: re-read on every tick (the clock above), so
  // a model's rest counts down and ends without anything else changing.
  const rest = facts?.modelsRestMs;
  const signals = facts
    ? petSignals({
        ...facts,
        status,
        online,
        modelsRestMs: typeof rest === "function" ? rest() : rest,
      })
    : null;

  const hush = useCallback(() => {
    clearTimeout(sayTimer.current);
    setSaying(false);
  }, []);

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
      // A tap also says what's going on: the status light and the sensors, in words.
      if (gesture === "tap" && facts) {
        setSaying(true);
        clearTimeout(sayTimer.current);
        sayTimer.current = setTimeout(() => setSaying(false), SAY_MS);
      }
    },
    [mood, personality, facts],
  );

  const act = reaction ?? idleAct;
  return {
    identity,
    mood,
    act,
    // Covered, or left alone: no movement at all until something happens.
    still: paused || (!act && !BUSY_MOODS.has(mood) && idleMs >= REST_AFTER_MS),
    signals,
    // Covered (a sheet over the home): the words aren't shown under it.
    saying: saying && !paused && Boolean(signals),
    hush,
    onTap: () => touch("tap"),
    onHold: () => touch("hold"),
  };
}
