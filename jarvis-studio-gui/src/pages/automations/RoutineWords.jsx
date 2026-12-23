/* RoutineWords.jsx — when a routine runs and how, as a sentence whose underlined words open
   the choice behind them. Used by a routine's page, where each change is saved at once, and
   by the page that makes a new one. */
import { useState } from "react";
import { Acts, Choice, Note } from "../../components/page";
import Sheet from "../../components/Sheet";
import { routinePlan } from "../../brain/schedule/routines";
import { dayName } from "../../brain/schedule/weekdays";
import { clock } from "../dates";
import { cap, daysWords, modeOf, daySet, WEEK } from "./routineDraft";

/** A link, not a button: a button's words can't run on over the end of a line. */
const Word = ({ children, onClick }) => (
  <a
    className="pg-word"
    role="button"
    href="#change"
    onClick={(e) => {
      e.preventDefault();
      onClick();
    }}
    onKeyDown={(e) => {
      if (e.key !== " ") return;
      e.preventDefault();
      onClick();
    }}
  >
    {children}
  </a>
);

const DAY_CHOICES = [
  { value: "daily", title: "Every day" },
  { value: "weekdays", title: "On weekdays" },
  { value: "weekends", title: "At weekends" },
  { value: "custom", title: "On days you pick" },
];
const HOME = {
  value: "home",
  title: "When you get home",
  sub: "When the phone joins the Wi-Fi where your TV or PC answers",
};

/** `d`: the draft (routineDraft.js). `onChange(patch)` saves or keeps it. `onPc`: its time is the
 *  paired PC's, not this phone's. `children`: what it does, in the middle of the sentence. */
export default function RoutineWords({ d, onPc, onChange, children }) {
  const [asking, setAsking] = useState(null); // "when" | "days" | "time" | "closed" | "notice"
  const [days, setDays] = useState(null); // chosen, waiting for a time
  const plan = d.background && d.prompt.trim() ? routinePlan(d.prompt) : null;
  const byItself = d.background && Boolean(plan);
  const close = () => {
    setAsking(null);
    setDays(null);
  };
  const change = (patch) => {
    close();
    onChange(patch);
  };
  // Days without a time mean nothing yet: ask for the time before anything is saved.
  const onDays = (next) => {
    if (d.time) return change({ when: "time", days: next });
    setDays(next);
    setAsking("time");
  };

  return (
    <>
      <p className="pg-voice pg-voice--set">
        {d.when === "ask" && (
          <>
            <Word onClick={() => setAsking("when")}>Only when you ask</Word>, I do this:
          </>
        )}
        {d.when === "home" && (
          <>
            <Word onClick={() => setAsking("when")}>When you get home</Word>, I send a notification.
            Tap it and I do this:
          </>
        )}
        {d.when === "time" && (
          <>
            <Word onClick={() => setAsking("when")}>{daysWords(d.days)}</Word> at{" "}
            <Word onClick={() => setAsking("time")}>{clock(d.time)}</Word>{" "}
            {onPc ? "your PC does this:" : "I do this:"}
          </>
        )}
      </p>
      {children}
      {d.when === "time" && !onPc && (
        <p className="pg-voice pg-voice--set">
          If I’m closed, I{" "}
          <Word onClick={() => setAsking("closed")}>
            {byItself ? "do it by myself" : "wait for your tap"}
          </Word>
          . The notification{" "}
          <Word onClick={() => setAsking("notice")}>
            {d.brief
              ? "adds the weather and your day"
              : byItself
                ? "says what I did"
                : "says it’s time"}
          </Word>
          .
        </p>
      )}
      {d.when === "time" && d.background && !plan && !onPc && d.prompt.trim() && (
        <Note>
          You asked me to do it by myself, but these steps need me open, so I still wait for your
          tap.
        </Note>
      )}

      {asking === "when" && (
        <Sheet open low title="When?" onClose={close}>
          <Choice
            label="When?"
            options={[...DAY_CHOICES, HOME, { value: "ask", title: "Only when you ask" }]}
            value={d.when === "time" ? modeOf(d.days) : d.when}
            onPick={(v) => {
              if (v === "ask") change({ when: "ask", time: "" });
              else if (v === "home") change({ when: "home" });
              else if (v === "custom") setAsking("days");
              else onDays(daySet(v));
            }}
          />
        </Sheet>
      )}
      {asking === "days" && (
        <DaysSheet
          days={d.when === "time" && modeOf(d.days) !== "daily" ? d.days : []}
          onDone={onDays}
          onClose={close}
        />
      )}
      {asking === "time" && (
        <TimeSheet
          time={d.time}
          onDone={(time) => change({ when: "time", time, days: days ?? d.days })}
          onClose={close}
        />
      )}
      {asking === "closed" && (
        <Sheet open low title="If I’m closed at that time" onClose={close}>
          <Choice
            label="If I’m closed at that time"
            value={d.background ? "self" : "tap"}
            onPick={(v) => change({ background: v === "self" })}
            options={[
              {
                value: "tap",
                title: "I wait for your tap",
                sub: "You get a notification, and tapping it starts everything",
              },
              { value: "self", title: "I do it by myself", sub: selfWords(d.prompt) },
            ]}
          />
          <Note>A call still waits for your OK.</Note>
        </Sheet>
      )}
      {asking === "notice" && (
        <Sheet open low title="What should the notification say?" onClose={close}>
          <Choice
            label="What should the notification say?"
            value={d.brief ? "brief" : "plain"}
            onPick={(v) => change({ brief: v === "brief" })}
            options={[
              { value: "plain", title: byItself ? "What I did" : "That it’s time" },
              {
                value: "brief",
                title: "The weather and your day too",
                sub: "Your AI model writes it then, even with me closed",
              },
            ]}
          />
          <Note>
            For that I only read the weather and today’s calendar. It’s hidden on the lock screen.
          </Note>
        </Sheet>
      )}
    </>
  );
}

/** What the phone would do alone, from the same compiler the alarm list uses. */
function selfWords(prompt) {
  const steps = prompt.trim() ? routinePlan(prompt)?.steps : null;
  if (steps) return cap(steps.map((s) => s.says).join(", then "));
  return "Works for switches like Do Not Disturb, the flashlight, the ringer and volume, and for calls. These steps need me open, so I’d still wait for your tap";
}

function DaysSheet({ days, onDone, onClose }) {
  const [picked, setPicked] = useState(days);
  const turn = (i) => setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]));
  return (
    <Sheet open low title="Which days?" onClose={onClose}>
      <div className="auto-days" role="group" aria-label="Days">
        {WEEK.map((i) => (
          <button
            key={i}
            type="button"
            aria-label={cap(dayName(i))}
            aria-pressed={picked.includes(i)}
            onClick={() => turn(i)}
          >
            {cap(dayName(i).slice(0, 2))}
          </button>
        ))}
      </div>
      <Acts>
        <button
          type="button"
          className="pg-main"
          disabled={!picked.length}
          onClick={() => onDone(picked)}
        >
          Save
        </button>
        <button type="button" className="pg-second" onClick={onClose}>
          Cancel
        </button>
      </Acts>
    </Sheet>
  );
}

function TimeSheet({ time, onDone, onClose }) {
  const [at, setAt] = useState(time);
  return (
    <Sheet open low title="What time?" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (at) onDone(at);
        }}
      >
        <label className="pg-field auto-time">
          <input type="time" value={at} onChange={(e) => setAt(e.target.value)} aria-label="Time" />
        </label>
        <Acts>
          <button type="submit" className="pg-main" disabled={!at}>
            Save
          </button>
          <button type="button" className="pg-second" onClick={onClose}>
            Cancel
          </button>
        </Acts>
      </form>
    </Sheet>
  );
}
