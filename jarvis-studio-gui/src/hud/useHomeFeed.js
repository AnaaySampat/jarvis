/* useHomeFeed.js — reads what the phone home speaks from (homeFeed.js turns it into words):
   the agenda, timed routines and Activity timers in this WebView's storage, and the later-day
   reminders, missions and parked decisions the phone keeps. The clock ticks on each minute
   while JARVIS is on screen, and everything is read again then, when JARVIS comes back to the
   front and when the agenda changes. A native read that fails leaves what was read before:
   what has passed since drops out by its own time. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { coreCall } from "../brain/core";
import { makeKV, readJson } from "../brain/memory/store";
import { reminderList } from "../brain/platform";
import { listMissions } from "../brain/schedule/missions";
import { listRoutines } from "../brain/schedule/routines";
import { localISODate, onScheduleChange } from "../brain/schedule/store";
import { validTimers } from "../gestures/timers";
import { homeEvents, homeLines, homeNeeds, homeTask } from "./homeFeed";
import { useWaiting } from "./useWaiting";

const MINUTE = 60_000;

// The stores' own keys (schedule/store.ts, gestures/timers.js), read only: the agenda store
// hands out today's rows alone, without their dates, and the ring runs past midnight.
const AGENDA_KEY = "jarvis.android.schedule.v1";
const TIMERS_KEY = "jarvis.activity.timers.v1";

function readLocal() {
  const now = Date.now();
  const kv = makeKV();
  let agenda = {};
  try {
    const today = localISODate(new Date(now));
    agenda = coreCall("schedule.prune_past", readJson(kv, AGENDA_KEY, {}), today);
  } catch {
    /* unreadable: no sentence about it */
  }
  return { now, agenda, timers: validTimers(readJson(kv, TIMERS_KEY, [])) };
}

const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const NOTHING = { lines: [], events: [], needs: [], task: null };

/**
 * `enabled` false (the desktop shares HudApp): nothing is read and nothing ticks.
 * The agenda is read from its store, so HudApp's `schedule` (today's rows, no dates) and
 * `sysInfo` (what it says about setup is in `toFix`) aren't used.
 */
export function useHomeFeed({
  enabled = true,
  weather,
  routines,
  activeTask,
  toFix = [],
  onOpenWaiting,
}) {
  const waiting = useWaiting({ enabled });
  const [local, setLocal] = useState(() =>
    enabled ? readLocal() : { now: Date.now(), agenda: {}, timers: [] },
  );
  const [native, setNative] = useState({ reminders: [], missions: [] });
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    setLocal(readLocal());
    const turn = ++asked.current;
    const [reminders, missions] = await Promise.all([
      reminderList().catch(() => null),
      listMissions().catch(() => null),
    ]);
    if (turn !== asked.current) return; // a newer read is on its way
    setNative((prev) => {
      const next = { reminders: reminders ?? prev.reminders, missions: missions ?? prev.missions };
      return same(prev, next) ? prev : next;
    });
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let timer = 0;
    // On the minute, so "Next at 6:00" goes when it is 6:00.
    const tick = () => {
      clearTimeout(timer);
      if (!visible()) return;
      void refresh();
      timer = setTimeout(tick, MINUTE - (Date.now() % MINUTE) + 50);
    };
    tick();
    const off = onScheduleChange(() => void refresh());
    const doc = typeof document === "undefined" ? null : document;
    doc?.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      off();
      doc?.removeEventListener("visibilitychange", tick);
    };
  }, [enabled, refresh]);

  // When this weather came: the panel's data doesn't say, and with no network it stays.
  const [sky, setSky] = useState({ weather, at: local.now });
  if (sky.weather !== weather) setSky({ weather, at: local.now });

  // Read on every draw, like the routine lists beside it: saving or running one draws the
  // home again, and there is no other sign of it.
  const listed = enabled ? JSON.stringify(routines ?? listRoutines()) : "[]";
  const sources = useMemo(
    () => ({ agenda: local.agenda, timers: local.timers, ...native, routines: JSON.parse(listed) }),
    [local, native, listed],
  );
  const problem = toFix.find((r) => r.problem)?.problem;
  const now = local.now;
  const events = useMemo(() => (enabled ? homeEvents(sources, now) : []), [enabled, sources, now]);
  const lines = useMemo(
    () => (enabled ? homeLines({ now, weather, weatherAge: now - sky.at, sources, problem }) : []),
    [enabled, now, weather, sky.at, sources, problem],
  );
  const task = useMemo(() => homeTask(activeTask), [activeTask]);

  if (!enabled) return { now, ...NOTHING, waiting };
  return {
    now,
    lines,
    events,
    // The list's own clock is the newer one between two minutes.
    needs: homeNeeds({ rows: waiting.rows, toFix, now: Math.max(now, waiting.now), onOpenWaiting }),
    task,
    waiting,
  };
}
