/* useAutomations.js — what the phone itself keeps of the automations: later-day reminders
   (ReminderAlarms.kt), missions with their logs (Missions.kt) and what the operator keeps of
   phone tasks (OperatorTraceStore.kt). Read when the page opens, when JARVIS comes back to the
   front and every minute, since a check writes its log while JARVIS is closed. For each:
   undefined = being read, null = couldn't be read. */

import { useCallback, useEffect, useRef, useState } from "react";
import { assessTraces, listTraces, traceStatus } from "../../brain/memory/operatorTraces";
import { reminderList } from "../../brain/platform";
import { listMissions, missionView } from "../../brain/schedule/missions";

const REFRESH_MS = 60_000;

/** The switch and, when it is on, what each kept task would compile to. */
async function readLearning() {
  const s = await traceStatus();
  return { ...s, kept: s.enabled ? assessTraces(await listTraces()) : [] };
}
const orNull = (read) => read().catch(() => null);

export function useAutomations() {
  const [read, setRead] = useState({});
  const alive = useRef(false);

  const reload = useCallback(async () => {
    const [reminders, missions, learning] = await Promise.all([
      orNull(reminderList),
      orNull(listMissions),
      orNull(readLearning),
    ]);
    if (!alive.current) return;
    // A check left "started" long ago reads "Interrupted" against this moment.
    const at = Date.now();
    const views = missions?.map((m) => ({ ...missionView(m, at), time: m.time })) ?? null;
    setRead({ at, reminders, missions: views, learning });
  }, []);

  useEffect(() => {
    alive.current = true;
    void reload();
    const timer = setInterval(reload, REFRESH_MS);
    const doc = typeof document === "undefined" ? null : document;
    const onShow = () => doc?.visibilityState === "visible" && void reload();
    doc?.addEventListener("visibilitychange", onShow);
    return () => {
      alive.current = false;
      clearInterval(timer);
      doc?.removeEventListener("visibilitychange", onShow);
    };
  }, [reload]);

  return { ...read, reload };
}
