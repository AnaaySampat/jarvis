/* ReadTimetable.jsx — a PDF handed over as a timetable: what I read in it, day by day, to look
   over before it goes anywhere. Nothing is kept until the button is pressed. It is read on the
   phone (brain/study/pdfText.ts); only "Ask about it in chat" sends the file away, and says so. */
import { useEffect, useState } from "react";
import { Acts, Head, Note, Row, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { PDF_CAP } from "../../brain/attachments";
import { pdfText } from "../../brain/study/pdfText";
import { keepWeek, loadStudy, readSheet } from "../../brain/study/store";
import { localISODate } from "../../brain/schedule/store";
import { clock } from "../dates";
import { Needs } from "../settings/parts";
import { classSub, dayName } from "./timetableWords";

const PROBLEM = {
  locked: "This PDF is locked with a password, so I can’t open it.",
  broken: "I couldn’t open this PDF.",
  no_text: "This PDF is a picture of a page. I can only read a timetable whose words are text.",
  too_big: "This PDF is over 10 MB. A timetable is much smaller.",
  layout: "I couldn’t find a timetable I can read in this PDF.",
  empty: "There are days in this PDF, but no lecture or test with a time.",
};
PROBLEM.days = PROBLEM.layout;

/** One day of a timetable. */
export function DayRows({ day, name = dayName(day.date) }) {
  return (
    <>
      <Head>{name}</Head>
      {day.classes.map((c) => (
        <Row key={c.start + c.topic} big time={clock(c.start)} title={c.topic} sub={classSub(c)} />
      ))}
      {!day.classes.length && <Note>{day.off || "Nothing on the timetable."}</Note>}
    </>
  );
}

async function look(file) {
  if (file.size > PDF_CAP) return { problem: "too_big" };
  const read = await pdfText(new Uint8Array(await file.arrayBuffer()));
  if (!read.ok) return { problem: read.problem };
  const sheet = readSheet(read.boxes);
  return sheet.ok ? { week: sheet.week, unsure: sheet.unsure } : { problem: sheet.problem };
}

/** Mounted anew for another file. `file` a File; `onAsk(file)` gives it to the chat; `onSaved({added})` after it was kept. */
export default function ReadTimetable({ file, onClose, onSaved, onAsk }) {
  const [found, setFound] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    look(file)
      .catch(() => ({ problem: "broken" }))
      .then((r) => live && setFound(r));
    return () => {
      live = false;
    };
  }, [file]);

  if (!found)
    return (
      <Sheet open low title="Timetable" onClose={onClose}>
        <Voice>Reading {file.name}…</Voice>
      </Sheet>
    );
  if (found.problem)
    return (
      <Sheet open low title={file.name || "This PDF"} onClose={onClose}>
        <Voice>{PROBLEM[found.problem] ?? PROBLEM.broken}</Voice>
        {found.problem === "layout" && (
          <Note>
            I know tables with a column for the day and columns called Lecture 1, Lecture 2, with a
            time in each cell.
          </Note>
        )}
        {onAsk && found.problem !== "too_big" && (
          <>
            <Note>Asking about it in chat sends the file to Google’s Gemini.</Note>
            <Acts>
              <button
                type="button"
                className="pg-main pg-main--plain"
                onClick={() => {
                  onClose();
                  onAsk(file);
                }}
              >
                Ask about it in chat
              </button>
              <button type="button" className="pg-second" onClick={onClose}>
                Close
              </button>
            </Acts>
          </>
        )}
      </Sheet>
    );

  const { week, unsure } = found;
  const over = week.to < localISODate();
  const again = loadStudy().days.some((d) => d.date >= week.from && d.date <= week.to);
  return (
    <Sheet
      open
      title="Is this right?"
      onClose={onClose}
      action={{
        label: over ? "Keep it" : "Put it in my days",
        go: true,
        onClick: () => {
          const done = keepWeek(week);
          if (done.ok) onSaved(done);
          else setFailed(true);
        },
      }}
    >
      <Voice>
        {[week.batch, `${dayName(week.from)} to ${dayName(week.to)}`].filter(Boolean).join(". ")}.
      </Voice>
      {failed && <Needs>Your phone has no room left for JARVIS, so I couldn’t keep it.</Needs>}
      {unsure.length > 0 && (
        <>
          <Needs>I wasn’t sure about this. Check it against the PDF:</Needs>
          <ul className="td-list">
            {unsure.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </>
      )}
      {over && <Note>This week is over. I’ll keep its topics, and nothing goes in your days.</Note>}
      {again && !over && (
        <Note>
          I already have a timetable for these days. This one takes its place; what you added
          yourself stays.
        </Note>
      )}
      {week.days.map((d) => (
        <DayRows key={d.date} day={d} />
      ))}
      <div className="pg-g3">
        <Note>I keep the doubts times too, and tell you them when you ask.</Note>
      </div>
    </Sheet>
  );
}
