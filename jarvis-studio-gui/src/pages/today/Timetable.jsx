/* Timetable.jsx — the class timetable (brain/study/store.ts): the next test, how the last
   topics went, revision to say yes to, and the days ahead. What is shaky is only what the user
   said was. */
import { useEffect, useRef, useState } from "react";
import { Acts, Choice, Head, Note, Row, Switch, Voice } from "../../components/page";
import Icon from "../../components/Icon";
import Sheet from "../../components/Sheet";
import {
  addRevision,
  forgetTimetable,
  loadStudy,
  nextTest,
  onStudyChange,
  suggestRevision,
  unanswered,
  weakTopics,
} from "../../brain/study/store";
import { answerTopic, setEvening, syncEvening } from "../../brain/study/evening";
import { localISODate, onScheduleChange } from "../../brain/schedule/store";
import { clock } from "../dates";
import { Needs, Pick, Sure } from "../settings/parts";
import ReadTimetable, { DayRows } from "./ReadTimetable";
import { ahead, dayName, testLine } from "./timetableWords";

const WENT = [
  { value: "good", title: "Got it" },
  { value: "shaky", title: "Shaky", sub: "I’ll suggest time to go over it" },
  { value: "lost", title: "Lost", sub: "I’ll suggest more time, sooner" },
  { value: "off", title: "It didn’t happen" },
];
const HOURS = [18, 19, 20, 21, 22].map((h) => ({ value: h * 60, title: `${h}:00` }));

export default function Timetable(props) {
  return props.open ? <Open {...props} /> : null;
}

function Open({ onClose, onUpload, hud }) {
  const [file, setFile] = useState(null);
  const [asked, setAsked] = useState(null); // the topic whose answer is being given
  const [sure, setSure] = useState(false);
  const [said, setSaid] = useState("");
  const [skipped, setSkipped] = useState(() => new Set());
  const [phone, setPhone] = useState(undefined); // what the phone said about the evening
  const [, again] = useState(0);
  const input = useRef(null);
  const now = hud.feed.now;

  useEffect(() => {
    const offs = [onStudyChange, onScheduleChange].map((on) => on(() => again((n) => n + 1)));
    // Answers given on notifications come in here.
    void syncEvening().then(setPhone);
    return () => offs.forEach((off) => off());
  }, []);

  const study = loadStudy();
  const has = study.days.length > 0;
  const today = localISODate(new Date(now));
  const days = study.days.filter((d) => d.date >= today);
  const test = has ? nextTest(study.days) : null;
  const open = unanswered(study);
  const weak = weakTopics(study);
  const blocks = suggestRevision(study);
  const key = (b) => `${b.date}|${b.start}|${b.topic}`;
  const chosen = blocks.filter((b) => !skipped.has(key(b)));
  const { evening } = study;
  const change = (patch) => void setEvening({ ...evening, ...patch }).then(setPhone);

  return (
    <>
      <Sheet
        open
        title="Timetable"
        onClose={onClose}
        action={{
          label: has ? "Add another week" : "Add a timetable",
          onClick: () => input.current?.click(),
        }}
      >
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          aria-label="Timetable PDF"
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = "";
            if (picked) setFile(picked);
          }}
        />
        {!has && (
          <>
            <Voice>
              Give me the PDF your class sends each week, or share it to JARVIS from WhatsApp. I put
              the lectures and tests in your days, and ask in the evening how each topic went.
            </Voice>
            <div className="pg-g3">
              <Note>I read it on this phone. It isn’t sent anywhere.</Note>
            </div>
          </>
        )}
        {has && (
          <Voice>
            {test ? `Your next test: ${testLine(test, now)}.` : "There’s no test on it."}
            {!days.length && " The timetable I have is over."}
          </Voice>
        )}
        {said && (
          <div className="pg-g3" role="status">
            <Note>{said}</Note>
          </div>
        )}

        {open.length > 0 && <Head>How did it go?</Head>}
        {open.map((t) => (
          <Row
            key={t.id}
            title={t.topic}
            sub={t.date === today ? "Today" : dayName(t.date)}
            end={<span className="pg-dot" />}
            onClick={() => setAsked(t)}
          />
        ))}

        {blocks.length > 0 && (
          <>
            <Head>Time to go over it</Head>
            {blocks.map((b) => {
              const on = !skipped.has(key(b));
              return (
                <button
                  key={key(b)}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  className="pg-row pg-big td-block"
                  onClick={() =>
                    setSkipped((s) => {
                      const next = new Set(s);
                      if (on) next.add(key(b));
                      else next.delete(key(b));
                      return next;
                    })
                  }
                >
                  <time>{clock(b.start)}</time>
                  <span className="pg-row__text">
                    <span>{b.topic}</span>
                    <small>{`${ahead(b.date, now)}, until ${clock(b.end)}. ${b.why}`}</small>
                  </span>
                  {on && <Icon name="check" size={22} strokeWidth={2} />}
                </button>
              );
            })}
            <Acts>
              <button
                type="button"
                className="pg-main"
                disabled={!chosen.length}
                onClick={() => {
                  if (!addRevision(chosen))
                    return setSaid(
                      "Your phone has no room left for JARVIS, so I couldn’t keep it.",
                    );
                  setSaid(
                    `${chosen.length === 1 ? "It’s" : `All ${chosen.length} are`} in your days now. Today shows them, and you can move them there.`,
                  );
                }}
              >
                {chosen.length > 1 ? `Put ${chosen.length} in my days` : "Put it in my days"}
              </button>
            </Acts>
          </>
        )}

        {days.map((d) => (
          <DayRows key={d.date} day={d} name={ahead(d.date, now)} />
        ))}

        {weak.length > 0 && <Head>Shaky or lost, you said</Head>}
        {weak.map((t) => (
          <Row
            key={t.id}
            title={t.topic}
            sub={`${t.answer === "lost" ? "Lost" : "Shaky"}, ${dayName(t.date)}`}
            onClick={() => setAsked(t)}
          />
        ))}

        {has && (
          <>
            <Head>In the evening</Head>
            <Switch
              title="Ask me how each topic went"
              sub="A notification for each lecture and each revision of that day"
              on={evening.on}
              onChange={(on) => change({ on })}
            />
            {evening.on && (
              <Pick
                name="At"
                ask="When should I ask?"
                options={HOURS}
                value={evening.askAt}
                shown={`${Math.floor(evening.askAt / 60)}:${String(evening.askAt % 60).padStart(2, "0")}`}
                onPick={(askAt) => change({ askAt })}
              />
            )}
            {evening.on && phone === null && (
              <Needs>Your phone didn’t take this, so I can’t ask. Open this page again.</Needs>
            )}
            {evening.on && phone?.notifications === false && (
              <Needs>JARVIS’s notifications are off, so you won’t see the question.</Needs>
            )}
            <button type="button" className="pg-link pg-link--stop" onClick={() => setSure(true)}>
              Remove the timetable
            </button>
          </>
        )}
      </Sheet>

      {asked && (
        <Sheet open low title={asked.topic} onClose={() => setAsked(null)}>
          <Choice
            label="How did it go?"
            options={WENT}
            value={asked.answer}
            onPick={(went) => {
              setAsked(null);
              if (!answerTopic(asked, went))
                setSaid("Your phone has no room left for JARVIS, so I couldn’t keep that.");
            }}
          />
        </Sheet>
      )}
      <Sure
        open={sure}
        title="Remove the timetable?"
        go="Remove it"
        onGo={() => {
          forgetTimetable();
          void syncEvening().then(setPhone);
          setSaid("It’s gone, and so are its lectures and tests from today on.");
        }}
        onClose={() => setSure(false)}
      >
        Its lectures and tests leave your days. Your revision and what you said about each topic
        stay.
      </Sure>
      {file && (
        <ReadTimetable
          file={file}
          onAsk={onUpload}
          onClose={() => setFile(null)}
          onSaved={({ added }) => {
            setFile(null);
            setSaid(added ? `${added} lectures and tests are in your days now.` : "I kept it.");
            void syncEvening().then(setPhone);
          }}
        />
      )}
    </>
  );
}
