/* useStudySync.js — keeps the phone's evening question (StudyEvening.kt) and what it notices
   (Notices.kt) in step with the agenda, and takes in what was answered on notifications: at the
   start, when JARVIS comes forward and after a change. */
import { useEffect } from "react";
import { setNotices, syncNotices } from "../brain/notice/store";
import { onScheduleChange } from "../brain/schedule/store";
import { syncEvening } from "../brain/study/evening";
import { onStudyChange } from "../brain/study/store";

const SETTLE_MS = 800;
/** With JARVIS on screen the phone doesn't ring, so the home asks it what became true. */
const LOOK_MS = 5 * 60_000;

export function useStudySync(enabled) {
  useEffect(() => {
    if (!enabled) return undefined;
    let timer = 0;
    const soon = () => {
      clearTimeout(timer);
      // The answers first: a topic that is shaky now is something to notice.
      timer = setTimeout(() => void syncEvening().then(syncNotices), SETTLE_MS);
    };
    const seen = () => document.visibilityState === "visible" && soon();
    soon();
    const offs = [onScheduleChange(soon), onStudyChange(soon)];
    document.addEventListener("visibilitychange", seen);
    const look = setInterval(
      () => document.visibilityState === "visible" && void setNotices("get"),
      LOOK_MS,
    );
    return () => {
      clearTimeout(timer);
      clearInterval(look);
      offs.forEach((off) => off());
      document.removeEventListener("visibilitychange", seen);
    };
  }, [enabled]);
}
