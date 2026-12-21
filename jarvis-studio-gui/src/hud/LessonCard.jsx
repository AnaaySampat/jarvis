/* LessonCard.jsx — one row of Memory ▸ Lessons: what the nightly look at failed tasks
   suggested (brain/proof.ts), and the switch that makes it count. Nothing reads a lesson
   that isn't on. */

import { useState } from "react";
import { setLesson } from "../brain/proof";

const STATE = { proposed: "Suggested", on: "On", off: "Off" };

export function LessonCard({ lesson, forget, onChanged }) {
  const [note, setNote] = useState("");
  const on = lesson.state === "on";
  const toggle = () => {
    const saved = setLesson(lesson.id, on ? "off" : "on");
    setNote(saved ? "" : "That didn't change.");
    if (saved) onChanged?.();
  };
  return (
    <div className="memx-card">
      <div className="memx-row">
        <span className="memx-text">
          {lesson.where}: {lesson.line}
        </span>
        <span className="memx-badge">{STATE[lesson.state] || STATE.off}</span>
        <button type="button" className="memx-open" onClick={toggle}>
          {on ? "Turn off" : "Turn on"}
        </button>
        {forget}
      </div>
      <p className="memx-steps">
        It went wrong {lesson.because} times
        {lesson.model ? ` with ${lesson.model.slice(lesson.model.indexOf("/") + 1)}` : ""}.
      </p>
      {note && <p className="memx-steps">{note}</p>}
    </div>
  );
}
