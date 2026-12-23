/* WaitingSheet.jsx — what waits for your OK, opened from the card on the phone's home: who
   it's for, the exact words that will go, how long it still waits, and Send, Call or the
   people to pick from. What it reads and how an answer goes is useWaiting.js; this only
   shows it. Cancel is never the filled button. */
import Sheet from "../components/Sheet";
import { APPROVE, optionsOf, timeLeft } from "./useWaiting";
import "./waitingSheet.css";

/** What goes, exactly as the row holds it: its own words are what a Send sends. */
function Words({ d }) {
  const p = d.payload || {};
  if (d.kind === "message") {
    const text = typeof p.text === "string" && p.text ? p.text : d.body;
    const file = typeof p.fileName === "string" ? p.fileName : "";
    return (
      <>
        {text && (
          <blockquote className="ws-words" dir="auto">
            {text}
          </blockquote>
        )}
        {file && <p className="ws-note">With the file {file}</p>}
      </>
    );
  }
  // A question's body starts with the same names as its buttons.
  const names = optionsOf(d).join(" or ");
  const body = String(d.body || "")
    .split("\n")
    .filter((line) => line.trim() && line !== names)
    .join("\n");
  return body ? <p className="ws-note">{body}</p> : null;
}

function Row({ d, now, busy, answer }) {
  const go = APPROVE[d.kind];
  return (
    <section className="ws-row" aria-label={d.title}>
      <h3 className="ws-title">{d.title}</h3>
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

export default function WaitingSheet({ open, onClose, waiting }) {
  const { rows, now, busy, said, answer, clearSaid } = waiting;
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
      {said && (
        <p className="ws-said" role="status">
          {said}
        </p>
      )}
      {soonest.map((d) => (
        <Row key={d.id} d={d} now={now} busy={busy !== null} answer={answer} />
      ))}
      {rows.length === 0 && (
        <>
          <p className="ws-note">{said ? "Nothing else is waiting." : "Nothing is waiting."}</p>
          <button type="button" className="ws-cancel" onClick={close}>
            Close
          </button>
        </>
      )}
      {rows.some((d) => d.kind === "question") && (
        <p className="ws-note">
          Picking a person sends nothing. The message to them gets its own Send.
        </p>
      )}
      {rows.length > 0 && <p className="ws-note">If you leave it, it runs out and nothing goes.</p>}
    </Sheet>
  );
}
