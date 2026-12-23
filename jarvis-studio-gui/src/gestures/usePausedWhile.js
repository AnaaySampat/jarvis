/* usePausedWhile.js — while gestures are being set up they do nothing: a session that ran is
   paused and goes on as it was afterwards, and a camera turned on to practise is turned off. */
import { useEffect, useRef } from "react";

export function usePausedWhile(controls) {
  const latest = useRef(controls);
  useEffect(() => {
    latest.current = controls;
  }, [controls]);
  useEffect(() => {
    const initial = latest.current;
    const wasActive = initial.status.running || initial.status.starting;
    const wasPaused = Boolean(initial.paused);
    if (wasActive && !wasPaused) initial.setPaused(true);
    return () => {
      const current = latest.current;
      if (current.calibrating) current.cancelCalibration?.();
      if (current.practice) current.setPractice(false);
      if (!wasActive && (current.status.running || current.status.starting)) void current.stop();
      else if (wasActive && (current.status.running || current.status.starting))
        current.setPaused(wasPaused);
    };
  }, []);
}
