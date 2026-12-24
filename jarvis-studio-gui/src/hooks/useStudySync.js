/* useStudySync.js — keeps the phone's evening question (StudyEvening.kt) in step with the
   agenda, and takes in what was answered on notifications: at the start, when JARVIS comes
   forward and after a change. Does nothing without a timetable. */
import { useEffect } from "react";
import { onScheduleChange } from "../brain/schedule/store";
import { syncEvening } from "../brain/study/evening";
import { onStudyChange } from "../brain/study/store";

const SETTLE_MS = 800;

export function useStudySync(enabled) {
  useEffect(() => {
    if (!enabled) return undefined;
    let timer = 0;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void syncEvening(), SETTLE_MS);
    };
    const seen = () => document.visibilityState === "visible" && soon();
    soon();
    const offs = [onScheduleChange(soon), onStudyChange(soon)];
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearTimeout(timer);
      offs.forEach((off) => off());
      document.removeEventListener("visibilitychange", seen);
    };
  }, [enabled]);
}
