/* useWaiting.js — what still waits for your answer on the phone (Decisions.kt): a send or
   call to approve, or a "which one?" question. A phone task's step isn't here: it is pressed
   in the app the task drives, so it's answered over that app. Most of these are answered on
   the card or the notification; these are the ones that were parked there (the turn gave up,
   or the notification said "Open JARVIS to choose"), so each can still be answered, or
   cancelled, from inside the app (WaitingSheet, WaitingWidget).

   Answers go through the same native router as the in-app card (decision_answer), so the
   first answer wins wherever it is given, and a Send runs exactly what the row holds. No
   turn waits on them, so native hands each one over like a notification's answer
   (collectDecisions): the chat row, the contact and the approval ledger settle. The list is
   read on open, when JARVIS comes back to the front, every 15 s while shown and
   after each answer. */

import { useCallback, useEffect, useState } from "react";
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

/** `enabled` false (the desktop): nothing is read. */
export function useWaiting({ list = decisionList, router, enabled = true } = {}) {
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(null); // the id being answered
  const [said, setSaid] = useState(null); // the last answer's own summary
  const [now, setNow] = useState(0); // when the list was last read, for "min left"

  const reload = useCallback(async () => {
    let next = [];
    try {
      next = await list();
    } catch {
      /* unreadable: nothing is offered that couldn't be answered */
    }
    // Nothing waits, and nothing did: the home isn't drawn again for that.
    setRows((prev) => (prev.length || next.length ? next : prev));
    setNow((prev) => (next.length ? Date.now() : prev));
  }, [list]);

  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const look = () => alive && void reload();
    look();
    const timer = setInterval(look, REFRESH_MS);
    const doc = typeof document === "undefined" ? null : document;
    const onShow = () => doc?.visibilityState === "visible" && look();
    doc?.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      doc?.removeEventListener("visibilitychange", onShow);
    };
  }, [enabled, reload]);

  const answer = async (d, ans) => {
    const r = router ?? androidPlatform.direct?.decisions;
    if (!r) return;
    setBusy(d.id);
    try {
      const res = await r.answer(d.id, ans, "list");
      // The phone's own words: "Cancelled.", the send's result, or "already answered".
      setSaid(res?.summary || (res?.ok ? "Done." : "That didn't go through."));
    } catch {
      setSaid("That didn't go through.");
    } finally {
      setBusy(null);
      // A look that fails is made up for when JARVIS is next opened (useTaskCenter.js).
      await collectDecisions().catch(() => {});
      await reload();
    }
  };

  const clearSaid = useCallback(() => setSaid(null), []);

  return { rows, now, busy, said, answer, reload, clearSaid };
}
