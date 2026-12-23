/* Said.jsx — what came of a press, under what was pressed (useDo.js). */
import "./said.css";

export default function Said({ said }) {
  return (
    <p className={`pg-note pg-said${said?.bad ? " is-bad" : ""}`} role="status">
      {said?.text}
    </p>
  );
}
