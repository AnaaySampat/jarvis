/* WaitingWidget.jsx — what still waits for your answer on the phone (Decisions.kt): a
   send or call to approve, or a "which one?" question. A phone task's step isn't here: it
   is pressed in the app the task drives, so it's answered over that app. Most of these
   are answered on the card or the notification; this list is for the ones that were
   parked there (the turn gave up, or the notification said "Open JARVIS to choose"), so
   each can still be answered, or cancelled, from inside the app. Nothing shows when
   nothing waits.

   Answers go through the same native router as the in-app card (decision_answer), so the
   first answer wins wherever it is given, and a Send runs exactly what the row holds. No
   turn waits on them, so native hands each one over like a notification's answer
   (collectDecisions): the chat row, the contact and the approval ledger settle. The list is
   read on open, when JARVIS comes back to the front, every 15 s while shown and
   after each answer. */

import { useCallback, useEffect, useState } from "react";
import { collectDecisions } from "../brain/decisions";
import { androidPlatform, decisionList } from "../brain/platform";
import { Widget } from "./widgets";

const REFRESH_MS = 15_000;

const APPROVE = { message: "Send", call: "Call" };

/** The person a row is about, and the words that go, in plain lines. */
function lines(d) {
  const p = d.payload || {};
  if (d.kind === "question") return [d.title, d.body].filter(Boolean);
  const file = typeof p.fileName === "string" && p.fileName ? `📎 ${p.fileName}` : "";
  return [d.title, d.body, file].filter(Boolean);
}

/** The minutes left to answer, for the row's small print. */
function left(d, now) {
  const mins = Math.max(0, Math.round((d.expiresAt - now) / 60_000));
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min left` : `${mins} min left`;
}

export default function WaitingWidget({ list = decisionList, router }) {
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(null);
  const [said, setSaid] = useState(null); // the last answer's own summary
  const [now, setNow] = useState(0); // when the list was last read, for "min left"

  const load = useCallback(async () => {
    try {
      setRows(await list());
    } catch {
      setRows([]);
    }
    setNow(Date.now());
  }, [list]);

  useEffect(() => {
    let alive = true;
    const reload = () => alive && void load();
    reload();
    const timer = setInterval(reload, REFRESH_MS);
    const doc = typeof document === "undefined" ? null : document;
    const onShow = () => doc?.visibilityState === "visible" && reload();
    doc?.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      doc?.removeEventListener("visibilitychange", onShow);
    };
  }, [load]);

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
      await load();
    }
  };

  if (rows.length === 0 && !said) return null;
  return (
    <Widget
      id="waiting"
      icon="bell"
      title="Waiting for you"
      open={open}
      onToggle={setOpen}
      meta={rows.length ? `${rows.length} to answer` : null}
      summary={rows.length ? rows[0].title : "Nothing waiting"}
    >
      <div className="rt">
        {said && (
          <p className="rt-note" role="status">
            {said}
          </p>
        )}
        {rows.length === 0 && <div className="wd-empty">Nothing else is waiting.</div>}
        {rows.map((d) => {
          const options = Array.isArray(d.payload?.options) ? d.payload.options : [];
          return (
            <div key={d.id} className="rt-item is-open">
              <div className="rt-detail">
                {lines(d).map((l, i) => (
                  <p key={i} className={i === 0 ? "rt-name" : "rt-steps"}>
                    {l}
                  </p>
                ))}
                <p className="rt-when">{left(d, now)}</p>
                <div className="rt-acts">
                  {d.kind === "question"
                    ? options.map((name, i) => (
                        <button
                          key={`${name}-${i}`}
                          type="button"
                          className="rt-btn"
                          disabled={busy !== null}
                          onClick={() => answer(d, `pick:${i}`)}
                        >
                          {name}
                        </button>
                      ))
                    : APPROVE[d.kind] && (
                        <button
                          type="button"
                          className="rt-btn"
                          disabled={busy !== null}
                          onClick={() => answer(d, "send")}
                        >
                          {APPROVE[d.kind]}
                        </button>
                      )}
                  <button
                    type="button"
                    className="rt-btn rt-btn--danger"
                    disabled={busy !== null}
                    onClick={() => answer(d, "cancel")}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        <p className="rt-note">
          Picking a person sends nothing: the message to them gets its own Send. These run out on
          their own if you leave them.
        </p>
      </div>
    </Widget>
  );
}
