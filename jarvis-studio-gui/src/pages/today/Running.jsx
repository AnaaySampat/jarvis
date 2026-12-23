/* Running.jsx — a task that is running: what it is at, how far when that is known, and Stop. */
import { homeTask } from "../../hud/homeFeed";
import { STATE_WORDS } from "./tasks";

export default function Running({ piece, onOpen, onStop }) {
  const { steps, done, total } = homeTask(piece.main);
  const last = steps.at(-1);
  const sub = total
    ? `Step ${Math.min(done + 1, total)} of ${total}`
    : last?.text || STATE_WORDS[piece.state];
  return (
    <div className="pg-card">
      <span
        className={`pg-left pg-left--live${total ? "" : " td-going"}`}
        style={total ? { "--p": `${(done / total) * 100}%` } : undefined}
      />
      <button type="button" className="pg-row__text" onClick={onOpen}>
        <span>{piece.goal}</span>
        <small>{sub}</small>
      </button>
      <button type="button" className="pg-link pg-link--stop" onClick={onStop}>
        Stop
      </button>
    </div>
  );
}
