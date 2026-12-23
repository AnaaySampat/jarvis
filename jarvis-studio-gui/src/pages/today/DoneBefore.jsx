/* DoneBefore.jsx — every task still on the list, by day, newest first. */
import { Fragment } from "react";
import { Head, Row, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { clockAt, dayWords } from "../dates";
import { isBad, isOver, STATE_WORDS } from "./tasks";

export default function DoneBefore({ open, work, now, onOpen, onClear, onClose }) {
  if (!open) return null;
  const days = new Map();
  for (const p of work) {
    const day = dayWords(p.at, now) || "Before I was last opened";
    days.set(day, [...(days.get(day) ?? []), p]);
  }
  return (
    <Sheet
      open
      title="What I’ve done"
      onClose={onClose}
      actions={
        work.some(isOver) && (
          <button type="button" className="pg-tool" onClick={onClear}>
            Clear finished
          </button>
        )
      }
    >
      {!work.length && (
        <Voice>
          Nothing yet. What I do on this phone, your PC or your TV is listed here, with its steps
          and what I checked it against.
        </Voice>
      )}
      <div className="td-two">
        {[...days].map(([day, list]) => (
          <Fragment key={day}>
            <Head>{day}</Head>
            {list.map((p) => (
              <Row
                key={p.id}
                time={p.at ? clockAt(p.at) : undefined}
                title={p.goal}
                sub={STATE_WORDS[p.state]}
                bad={isBad(p.state)}
                onClick={() => onOpen(p.id)}
              />
            ))}
          </Fragment>
        ))}
      </div>
    </Sheet>
  );
}
