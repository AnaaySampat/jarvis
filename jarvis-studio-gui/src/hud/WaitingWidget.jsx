/* WaitingWidget.jsx — the parked sends, calls and questions of useWaiting.js as a card for the
   HUD. Nothing shows when nothing waits. */

import { useState } from "react";
import { APPROVE, optionsOf, timeLeft, useWaiting } from "./useWaiting";
import { Widget } from "./widgets";

/** The person a row is about, and the words that go, in plain lines. */
function lines(d) {
  const p = d.payload || {};
  if (d.kind === "question") return [d.title, d.body].filter(Boolean);
  const file = typeof p.fileName === "string" && p.fileName ? `📎 ${p.fileName}` : "";
  return [d.title, d.body, file].filter(Boolean);
}

export default function WaitingWidget({ list, router }) {
  const [open, setOpen] = useState(true);
  const { rows, now, busy, said, answer } = useWaiting({ list, router });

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
          const options = optionsOf(d);
          return (
            <div key={d.id} className="rt-item is-open">
              <div className="rt-detail">
                {lines(d).map((l, i) => (
                  <p key={i} className={i === 0 ? "rt-name" : "rt-steps"}>
                    {l}
                  </p>
                ))}
                <p className="rt-when">{timeLeft(d, now)}</p>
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
