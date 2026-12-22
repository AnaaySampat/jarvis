/* Turns that start without anyone typing: timed routines (and taps on their
 * notifications), and links shared to JARVIS from other apps. Both poll (§5) and
 * both wait for the Keystore keys and an idle brain before they start a turn. */

import { useEffect, useRef } from "react";
import { pollRoutineTap, pollShare } from "../../brain/platform";
import { planHandedOver } from "../../brain/operator/modelPlan";
import { inTauri, isOffline } from "../../brain/tools/httpClient";
import {
  dueRoutines,
  markRoutineRan,
  routineTurn,
  syncPlanRuns,
  unmarkRoutineRan,
  syncRoutineAlarms,
  tappedRoutine,
} from "../../brain/schedule/routines";
import { syncIntentFires, syncStandingIntents } from "../../brain/schedule/intents";
import { linkUrl, parseLink } from "../../brain/remote/tv";
import { castPlan, noteShared, urlsIn } from "../../brain/remote/cast";
import { SHARE_KEY, kv } from "./storage";

export function useAutoTurns({
  secretsReady,
  busyRef,
  listeningRef,
  brainRef,
  sendMessage,
  pushWarning,
  tvSetUp,
  castSetUp = false,
}) {
  // Timed routines. Fires from here because this is the only place a brain turn can
  // run; the trade-off is it only happens while the WebView is awake (see routines.ts).
  // While JARVIS is closed a native alarm posts a notification instead, and a tap on it
  // lands here too (each tap's seq handled once). Skips while a turn or recording is in
  // flight and retries on the next tick, so a due routine never talks over the user.
  // Waits for the Keystore keys and for a network: a cold start from the notification ticks
  // at once, and a keyless or offline turn would fail the routine and still count it as run.
  useEffect(() => syncRoutineAlarms(), []);
  // Standing reminders the phone posted while JARVIS was closed (getting home, a message)
  // count against their intents when it comes back; the native list is refreshed once.
  useEffect(() => {
    syncStandingIntents();
    // Routines the phone ran by itself (PlanRunner.kt, F2) count as that day's run too.
    const count = () => {
      if (document.visibilityState !== "visible") return;
      void syncIntentFires();
      void syncPlanRuns();
    };
    count();
    document.addEventListener("visibilitychange", count);
    return () => document.removeEventListener("visibilitychange", count);
  }, []);
  const routineTapSeqRef = useRef(0);
  useEffect(() => {
    if (!secretsReady) return undefined;
    const idle = () =>
      document.visibilityState === "visible" &&
      !isOffline() &&
      !busyRef.current &&
      !listeningRef.current &&
      brainRef.current;
    let live = true;
    const tick = async () => {
      if (!idle()) return;
      // A briefing may just have found a model spent for the day: the tap on it that opened
      // JARVIS starts this turn, so what the phone learned has to be here first.
      if (inTauri()) await planHandedOver();
      if (!live || !idle()) return;
      const tap = await pollRoutineTap();
      if (!idle()) return;
      let due;
      let tapDate;
      if (tap && tap.seq !== routineTapSeqRef.current) {
        routineTapSeqRef.current = tap.seq;
        due = tappedRoutine(tap.name, tap.date);
        if (due) tapDate = tap.date;
      }
      due ??= dueRoutines()[0];
      if (!due) return;
      const routine = due.name;
      const mark = markRoutineRan(routine, new Date(), tapDate);
      // A run that wasn't taken or ended in an error doesn't count (once a day); a STOP
      // (null) does.
      void Promise.resolve(
        sendMessage(routineTurn(due), `Run ${routine}`, undefined, false, { routine }),
      ).then((result) => {
        if (result === false || result === "error") unmarkRoutineRan(routine, mark);
      });
    };
    void tick();
    const id = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("online", tick);
    return () => {
      live = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, [sendMessage, secretsReady, busyRef, listeningRef, brainRef]);

  // Share → JARVIS (ShareInbox.kt): a YouTube or Netflix link shared from another app
  // plays on the TV through dispatch, so the reply says what really happened. No model
  // turn: the rest of a share is another app's or web page's words, not the user's.
  // Polled (§5) whenever JARVIS comes forward — which a share makes it do — and every
  // few seconds while it's in front.
  useEffect(() => {
    if (!secretsReady) return undefined;
    const tick = async () => {
      if (document.visibilityState !== "visible" || busyRef.current || !brainRef.current) return;
      const share = await pollShare();
      if (!share?.seq) return;
      const key = `${share.boot}:${share.seq}`;
      if (kv.get(SHARE_KEY) === key) return;
      kv.set(SHARE_KEY, key);
      // Kept for "put this on the TV" later (remote/cast.ts), whatever happens now.
      noteShared(share.text);
      const link = parseLink(share.text);
      // A video, song or picture link only the Cast device can play (not YouTube/Netflix).
      let castOnly = "";
      try {
        if (!link) castOnly = urlsIn(share.text, 5).find((u) => castPlan(u).ok) || "";
      } catch {
        /* the Rust core isn't loaded: only YouTube/Netflix links, as before */
      }
      const url = link ? linkUrl(link) : castOnly;
      if (!url) {
        pushWarning(
          castSetUp
            ? "Shared with JARVIS: only a YouTube video or a link to a video, song or picture can be played on the TV."
            : "Shared with JARVIS: only a YouTube or Netflix link can be played on the TV.",
        );
      } else if (!tvSetUp && !castSetUp) {
        pushWarning("Set up your TV under Remote PC & TV to play shared links on it.");
      } else if (castOnly && !castSetUp) {
        pushWarning("Shared with JARVIS: only a YouTube or Netflix link can be played on the TV.");
      } else {
        // The device approval ("Put this on <TV>?") is asked inside tv_control.
        void sendMessage(`Play this on the TV: ${url}`, `📺 ${url}`, undefined, false, {
          action: { type: "tv_control", do: "cast", target: url },
        });
      }
    };
    void tick();
    const id = setInterval(tick, 5_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [sendMessage, secretsReady, pushWarning, tvSetUp, castSetUp, busyRef, brainRef]);
}
