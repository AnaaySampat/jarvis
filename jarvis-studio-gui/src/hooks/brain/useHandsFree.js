/* Hands-free with earbuds (brain/handsFree.ts, MASTERPLAN idea 7). While Settings ▸ Voice
 * ▸ Hands-free with earbuds is on, the phone's audio route is polled (AudioRoute.kt, a
 * seq that grows on a change: CLAUDE.md rule 4) and the core decides what JARVIS does
 * with it: barge-in on earbuds, a longer follow-up window, the driving profile. Off,
 * nothing is polled and JARVIS behaves as before. `handsFreeRef` is the decision now, for
 * code that runs outside a render (a turn being sent, a reply that just ended). */

import { useEffect, useMemo, useRef, useState } from "react";
import { pollAudioRoute } from "../../brain/platform";
import { handsFreeFallback, handsFreePolicy, setHandsFreeNow } from "../../brain/handsFree";

/** How often the route is read while the switch is on and JARVIS is on screen. A cheap
 *  read of what native already holds; a change shows within this. */
export const ROUTE_POLL_MS = 1500;

export function useHandsFree({ stored }) {
  const on = stored?.handsFree === true;
  const conversationMode = stored?.conversationMode === true;
  const [route, setRoute] = useState(null);

  useEffect(() => {
    if (!on) return undefined;
    let alive = true;
    let seq = null;
    let inFlight = false;
    const tick = async () => {
      // A hidden WebView is paused anyway; the next visibilitychange reads it again.
      if (inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const snapshot = await pollAudioRoute();
        // A failed read keeps the last route rather than forgetting the earbuds.
        if (alive && snapshot && snapshot.seq !== seq) {
          seq = snapshot.seq;
          setRoute(snapshot);
        }
      } finally {
        inFlight = false;
      }
    };
    void tick();
    const id = setInterval(tick, ROUTE_POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      setRoute(null); // switched off: the earbuds may be gone by the time it's back on
    };
  }, [on]);

  const handsFree = useMemo(() => {
    try {
      return handsFreePolicy(on ? route : null, { handsFree: on, conversationMode });
    } catch {
      return handsFreeFallback(conversationMode);
    }
  }, [on, route, conversationMode]);

  const handsFreeRef = useRef(handsFree);
  useEffect(() => {
    handsFreeRef.current = handsFree;
    setHandsFreeNow(on ? handsFree : null);
  }, [handsFree, on]);
  useEffect(() => () => setHandsFreeNow(null), []);

  return { handsFree, handsFreeRef };
}
