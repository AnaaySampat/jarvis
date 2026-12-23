/* AddSheet.jsx — something for today's list; or words for the home's bar when it should ring. */
import { useState } from "react";
import { Acts, Head, Row } from "../../components/page";
import Sheet from "../../components/Sheet";

/** What and when, for a new row or a changed one. A row that says when in words ("after
 *  lunch") keeps being asked in words. */
export function ItemForm({ item, done, onDone, onCancel }) {
  const [task, setTask] = useState(item?.task ?? "");
  const [time, setTime] = useState(item?.time ?? "");
  const clock = !item?.time || /^\d{2}:\d{2}$/.test(item.time);
  const what = task.trim();
  return (
    <form
      className="td-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (what) onDone({ task: what, time: time.trim() });
      }}
    >
      <label className="pg-label" htmlFor="td-what">
        What
      </label>
      <div className="pg-field">
        <input
          id="td-what"
          autoFocus
          maxLength={120}
          autoComplete="off"
          placeholder="Lunch with Dev"
          value={task}
          onChange={(e) => setTask(e.target.value)}
        />
      </div>
      <label className="pg-label" htmlFor="td-when">
        {item ? "When" : "When, if it has a time"}
      </label>
      <div className="pg-field">
        <input
          id="td-when"
          type={clock ? "time" : "text"}
          autoComplete="off"
          value={time}
          onChange={(e) => setTime(e.target.value)}
        />
      </div>
      <Acts>
        <button type="submit" className="pg-main" disabled={!what}>
          {done}
        </button>
        <button type="button" className="pg-second" onClick={onCancel}>
          Cancel
        </button>
      </Acts>
    </form>
  );
}

export default function AddSheet({ open, onClose, onAdd, onSay }) {
  return (
    <Sheet open={open} low title="Add to your day" onClose={onClose}>
      <ItemForm
        done="Add it"
        onCancel={onClose}
        onDone={(what) => {
          onClose();
          onAdd(what);
        }}
      />
      <Head>If it should ring</Head>
      <Row title="A reminder" onClick={() => onSay("Remind me ")} />
      <Row title="An alarm" onClick={() => onSay("Set an alarm for ")} />
      <Row title="A timer" onClick={() => onSay("Set a timer for ")} />
    </Sheet>
  );
}
