/* LaterRemindersWidget.jsx — the reminders set for a later day ("Friday at 5pm",
   "25 December"). Those ring as JARVIS's own notification (ReminderAlarms.kt), not a Clock
   alarm, and the agenda only covers the coming week, so this is the one place they can
   all be seen and cancelled. Read from the phone on open, when JARVIS comes back to the
   front, and after a cancel. Cancel goes through the dispatcher (`reminder` cancel),
   which takes the agenda row off too, and needs a second tap. */

import { useCallback, useEffect, useState } from "react";
import { reminderList } from "../brain/platform";
import { Widget } from "./widgets";

function when(at) {
  const d = new Date(at);
  const day = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day}, ${time}`;
}

export default function LaterRemindersWidget({ runAction, list = reminderList }) {
  const [open, setOpen] = useState(true);
  // undefined = loading, null = unreadable, else the list
  const [rows, setRows] = useState(undefined);
  const [armed, setArmed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);

  const load = useCallback(async () => {
    try {
      setRows(await list());
    } catch {
      setRows(null);
    }
  }, [list]);

  useEffect(() => {
    let alive = true;
    const reload = () => alive && void load();
    reload();
    const doc = typeof document === "undefined" ? null : document;
    const onShow = () => doc?.visibilityState === "visible" && reload();
    doc?.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      doc?.removeEventListener("visibilitychange", onShow);
    };
  }, [load]);

  const cancel = async (r) => {
    if (armed !== r.id) return setArmed(r.id);
    setArmed(null);
    setBusy(true);
    try {
      const res = await runAction({ type: "reminder", do: "cancel", id: r.id });
      setSaid(res?.summary ?? null);
    } finally {
      setBusy(false);
      await load();
    }
  };

  const shown = rows ?? [];
  return (
    <Widget
      id="later-reminders"
      icon="clock"
      title="Later reminders"
      open={open}
      onToggle={setOpen}
      meta={shown.length ? `${shown.length} set` : null}
      summary={shown.length ? `${shown[0].text}, ${when(shown[0].at)}` : "None set"}
    >
      {rows === undefined ? (
        <div className="wd-empty">Reading the phone's reminders…</div>
      ) : rows === null ? (
        <div className="wd-empty">Couldn't read the phone's reminders.</div>
      ) : (
        <div className="rt">
          {said && (
            <p className="rt-note" role="status">
              {said}
            </p>
          )}
          {rows.length === 0 && (
            <div className="wd-empty">
              None set. Say “remind me on Friday at 5 to call the coaching office” and it shows here
              until it rings.
            </div>
          )}
          {rows.map((r) => (
            <div key={r.id} className="rt-item">
              <div className="rt-row">
                <div className="rt-main">
                  <span className="rt-name">{r.text}</span>
                  <span className="rt-when">{when(r.at)}</span>
                </div>
                <button
                  type="button"
                  className={`rt-btn rt-btn--danger${armed === r.id ? " is-armed" : ""}`}
                  disabled={busy}
                  onClick={() => cancel(r)}
                  onBlur={() => armed === r.id && setArmed(null)}
                >
                  {armed === r.id ? "Tap again to cancel" : "Cancel"}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Widget>
  );
}
