/* useWaiting.js — what still waits for your answer on the phone (Decisions.kt): a send or
   call to approve, or a "which one?" question. A phone task's step isn't here: it is pressed
   in the app the task drives, so it's answered over that app. Most of these are answered on
   the card or the notification; these are the ones that were parked there (the turn gave up,
   or the notification said "Open JARVIS to choose"), so each can still be answered, or
   cancelled, from inside the app (WaitingSheet).

   Answers go through the same native router as the in-app card (decision_answer), so the
   first answer wins wherever it is given. A Send carries what the row said it was (`shown`):
   one whose words were edited meanwhile is refused, and is shown again as it is now. No
   turn waits on them, so native hands each one over like a notification's answer
   (collectDecisions): the chat row, the contact and the approval ledger settle. The list is
   read on open, when JARVIS comes back to the front, every 15 s while it is there and after
   each answer. A read that fails leaves the last rows: it doesn't mean nothing waits. */

import { useCallback, useEffect, useRef, useState } from "react";
import { collectDecisions } from "../brain/decisions";
import { androidPlatform, decisionList } from "../brain/platform";

const REFRESH_MS = 15_000;

/** The button that lets it go, by what it is. A question has its options instead. */
export const APPROVE = { message: "Send", call: "Call" };

/** The minutes left to answer. */
export function timeLeft(d, now) {
  const mins = Math.max(0, Math.round((d.expiresAt - now) / 60_000));
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min left` : `${mins} min left`;
}

/** The people a question offers, by name. */
export const optionsOf = (d) => (Array.isArray(d.payload?.options) ? d.payload.options : []);

/** What picking does, by what the question is for (comms.ts askWhichOne, Decisions.kt
 *  askForTask). A phone task's question isn't about people: the task goes on with the pick. */
export function afterPick(d) {
  if (d.kind !== "question" || d.payload?.task) return "";
  const next = { message: "message to them gets its own Send", call: "call gets its own Call" };
  const then = next[d.payload?.then?.action];
  return `Picking a person ${then ? `sends nothing. The ${then}.` : "sends nothing by itself."}`;
}

/** `enabled` false (the desktop): nothing is read. `list` answers null, or throws, when the
 *  phone can't be read. */
export function useWaiting({ list = decisionList, router, enabled = true } = {}) {
  const [all, setAll] = useState([]);
  const [busy, setBusy] = useState(null); // the id being answered
  // Answered, but not read again since: { id, turn } with the last read begun by then. The
  // row may still be here, and a second answer to it would only be refused.
  const [held, setHeld] = useState([]);
  const [said, setSaid] = useState(null); // the last answer's own summary: { id, text }
  const [now, setNow] = useState(0); // when the list was last looked at, for "min left"
  const asked = useRef(0);
  const shownTurn = useRef(0);
  const session = useRef(0); // one stay of the sheet: an answer from an earlier one is old news

  const reload = useCallback(async () => {
    const turn = ++asked.current;
    const next = await Promise.resolve()
      .then(list)
      .catch(() => null);
    if (turn < shownTurn.current) return; // a newer read is already shown
    if (!Array.isArray(next)) {
      setNow((prev) => (prev ? Date.now() : prev));
      return;
    }
    shownTurn.current = turn;
    // Nothing waits, and nothing did: the home isn't drawn again for that.
    setAll((prev) => (prev.length || next.length ? next : prev));
    setNow((prev) => (next.length ? Date.now() : prev));
    setHeld((prev) =>
      prev.some((h) => h.turn < turn) ? prev.filter((h) => h.turn >= turn) : prev,
    );
  }, [list]);

  useEffect(() => {
    if (!enabled) return undefined;
    const doc = typeof document === "undefined" ? null : document;
    let timer = 0;
    const look = () => {
      clearInterval(timer);
      if (doc?.visibilityState === "hidden") return;
      void reload();
      timer = setInterval(() => void reload(), REFRESH_MS);
    };
    look();
    // Answered on the notification: its window is see-through, so the page only loses the
    // focus and never hides.
    globalThis.addEventListener?.("focus", look);
    doc?.addEventListener("visibilitychange", look);
    return () => {
      globalThis.removeEventListener?.("focus", look);
      clearInterval(timer);
      doc?.removeEventListener("visibilitychange", look);
    };
  }, [enabled, reload]);

  const answer = async (d, ans) => {
    const r = router ?? androidPlatform.direct?.decisions;
    if (!r) return;
    const stay = session.current;
    let text = "That didn't go through.";
    setBusy(d.id);
    setSaid(null);
    try {
      const res = await r.answer(d.id, ans, "list", d.shown);
      // The phone's own words: "Cancelled.", the send's result, or "already answered".
      text = res?.summary || (res?.ok ? "Done." : text);
      // Edited since it was read: the row as it is now, to be asked about again.
      const row = res?.error === "changed" && res.decision;
      if (row) setAll((prev) => prev.map((x) => (x.id === row.id ? row : x)));
    } catch {
      /* said below */
    }
    if (stay === session.current) setSaid({ id: d.id, text });
    const turn = asked.current;
    setHeld((prev) => [...prev, { id: d.id, turn }]);
    setBusy(null);
    // A look that fails is made up for when JARVIS is next opened (useTaskCenter.js).
    await collectDecisions().catch(() => {});
    await reload();
  };

  /** The sheet went away: what was said there is over, also for an answer still on its way. */
  const clearSaid = useCallback(() => {
    session.current++;
    setSaid(null);
  }, []);

  return {
    // One whose time is up can't be answered, whether or not the phone could be read since.
    rows: all.filter((d) => !(d.expiresAt <= now)),
    now,
    busy,
    /** Whether `d` can't be answered at this moment. */
    locked: (d) => busy !== null || held.some((h) => h.id === d.id),
    said,
    answer,
    reload,
    clearSaid,
  };
}
