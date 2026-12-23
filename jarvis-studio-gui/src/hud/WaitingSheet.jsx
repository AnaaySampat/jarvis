/* WaitingSheet.jsx — what waits for your OK, opened from the card on the phone's home: who
   it's for, the exact words that will go, how long it still waits, and Send, Call or the
   people to pick from. With `only`, that one decision and never another in its place. What it
   reads and how an answer goes is useWaiting.js; this only shows it. Cancel is never the
   filled button. */
import Sheet from "../components/Sheet";
import { APPROVE, afterPick, optionsOf, timeLeft } from "./useWaiting";
import "./waitingSheet.css";

/** What goes, exactly as the row holds it: its own words are what a Send sends, and only they
 *  are quoted. With a file and no words, the body says what the file is and what is left to
 *  do ("File: Jet.html (12 KB). You tap Send in WhatsApp."). */
function Words({ d }) {
  const p = d.payload || {};
  if (d.kind === "message") {
    const text = typeof p.text === "string" ? p.text : "";
    const file = typeof p.fileName === "string" ? p.fileName : "";
    return (
      <>
        {text && (
          <blockquote className="ws-words" dir="auto">
            {text}
          </blockquote>
        )}
        {text && file && <p className="ws-note">With the file {file}</p>}
        {!text && d.body && <p className="ws-note">{d.body}</p>}
      </>
    );
  }
  // A question's body starts with the same names as its buttons.
  const names = optionsOf(d).join(" or ");
  const body = String(d.body || "")
    .split("\n")
    .filter((line) => line.trim() && line !== names)
    .join("\n");
  const then = afterPick(d);
  return (
    <>
      {body && <p className="ws-note">{body}</p>}
      {then && <p className="ws-note">{then}</p>}
    </>
  );
}

function Row({ d, now, busy, said, answer }) {
  const go = APPROVE[d.kind];
  return (
    <section className="ws-row" aria-label={d.title}>
      <h3 className="ws-title">{d.title}</h3>
      {said && (
        <p className="ws-said" role="status">
          {said}
        </p>
      )}
      <Words d={d} />
      <p className="ws-left">{timeLeft(d, now)}</p>
      <div className="ws-acts">
        {d.kind === "question" &&
          optionsOf(d).map((name, i) => (
            <button
              key={`${name}-${i}`}
              type="button"
              className="ws-pick"
              disabled={busy}
              onClick={() => answer(d, `pick:${i}`)}
            >
              {name}
            </button>
          ))}
        {go && (
          <button type="button" className="ws-go" disabled={busy} onClick={() => answer(d, "send")}>
            {go}
          </button>
        )}
        <button
          type="button"
          className="ws-cancel"
          disabled={busy}
          onClick={() => answer(d, "cancel")}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}

export default function WaitingSheet({ open, onClose, waiting, only = null }) {
  const { now, locked, answer, clearSaid } = waiting;
  const mine = (id) => only === null || id === only;
  const rows = waiting.rows.filter((d) => mine(d.id));
  const said = waiting.said && mine(waiting.said.id) ? waiting.said : null;
  // Said at its row while that is still here ("It was changed…"), otherwise on top.
  const over = said && !rows.some((d) => d.id === said.id) ? said.text : "";
  const close = () => {
    clearSaid?.(); // the next time it opens, that answer is old news
    onClose();
  };
  const soonest = [...rows].sort((a, b) => a.expiresAt - b.expiresAt);
  return (
    <Sheet
      open={open}
      title="Waiting for you"
      onClose={close}
      className="mobile-tools-sheet ws-sheet"
    >
      {over && (
        <p className="ws-said" role="status">
          {over}
        </p>
      )}
      {soonest.map((d) => (
        <Row
          key={d.id}
          d={d}
          now={now}
          busy={locked(d)}
          said={said?.id === d.id ? said.text : ""}
          answer={answer}
        />
      ))}
      {rows.length === 0 && (
        <>
          {only !== null ? (
            !over && <p className="ws-note">This one isn&apos;t waiting any more.</p>
          ) : (
            <p className="ws-note">{over ? "Nothing else is waiting." : "Nothing is waiting."}</p>
          )}
          <button type="button" className="ws-cancel" onClick={close}>
            Close
          </button>
        </>
      )}
      {rows.some((d) => !d.payload?.task) && (
        <p className="ws-note">If you leave it, it runs out and nothing goes.</p>
      )}
    </Sheet>
  );
}
