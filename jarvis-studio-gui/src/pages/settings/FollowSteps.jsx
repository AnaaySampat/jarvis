/* FollowSteps.jsx — a recipe or instructions, one step at a time, read aloud as you reach it.
   Timers are the Clock app's; what is left of one here is counted from when it was asked for. */
import { useState } from "react";
import { Acts, Head, Note, Row, Steps, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { cannotRun, stepLines } from "../../gestures/presentation";
import { timeLeft } from "../../gestures/timers";
import { AskLine, Needs } from "./parts";
import { Said } from "./Said";

const MAX = 15000; // what the config keeps (engine.ts)
const long = (seconds) => {
  const min = Math.round(seconds / 6) / 10;
  return seconds < 60 ? `${seconds}-second` : `${min}-minute`;
};

export default function FollowStepsPage({ controls, onClose }) {
  const { config, step } = controls;
  const [writing, setWriting] = useState(false);
  const steps = stepLines(config.steps);
  if (!steps.length || writing)
    return (
      <Write
        controls={controls}
        onClose={() => (writing ? setWriting(false) : onClose())}
        onDone={() => setWriting(false)}
      />
    );
  const off = (action) => cannotRun(controls, action);
  const last = step >= steps.length - 1;
  return (
    <Sheet
      open
      title="Follow steps"
      onClose={onClose}
      action={{
        label: !last ? "Next step" : steps.length > 1 ? "Say it again" : "Say it",
        disabled: off(last ? "steps.repeat" : "steps.next"),
        onClick: () => controls.act(last ? "steps.repeat" : "steps.next"),
      }}
      actions={
        <button type="button" className="pg-tool" onClick={() => setWriting(true)}>
          Change
        </button>
      }
    >
      {steps.length > 1 && (
        <div className="st-turn">
          <button
            type="button"
            data-gesture-safe="true"
            disabled={off("steps.previous")}
            onClick={() => controls.act("steps.previous")}
          >
            Step before
          </button>
          <span role="status">{`${step + 1} of ${steps.length}`}</span>
          {/* On the last step the bar says it. */}
          {last ? (
            <span className="st-turn__none" />
          ) : (
            <button
              type="button"
              data-gesture-safe="true"
              disabled={off("steps.repeat")}
              onClick={() => controls.act("steps.repeat")}
            >
              Say it
            </button>
          )}
        </div>
      )}
      <p className="pg-title st-step">{steps[step]}</p>
      <Said controls={controls} />
      <Timers controls={controls} label={`Step ${step + 1}: ${steps[step].slice(0, 120)}`} />
      {steps.length > 1 && (
        <>
          <Head>All of them</Head>
          <Steps
            steps={steps.map((text, i) => ({
              text,
              state: i < step ? "done" : i === step ? "now" : "todo",
            }))}
          />
        </>
      )}
    </Sheet>
  );
}

function Timers({ controls, label }) {
  const { timers, config } = controls;
  const [asking, setAsking] = useState(false);
  const [about, setAbout] = useState(null);
  const [problem, setProblem] = useState("");
  const running = timers.timers.some((t) => t.state === "running" && t.deadline > timers.now);
  const name = long(config.timerSeconds);
  const manage = async () => {
    setAbout(null);
    try {
      const r = await timers.manage();
      setProblem(r?.ok ? "" : r?.summary || "I couldn’t open your Clock.");
    } catch (e) {
      setProblem(e?.message || String(e));
    }
  };
  return (
    <>
      <Head>Timer</Head>
      <Row
        title={running ? `Start another ${name} timer` : `Start a ${name} timer`}
        sub={timers.busy ? "Asking your Clock…" : "Rings in your Clock app, also when I’m closed"}
        disabled={timers.busy || controls.blocked || controls.practice}
        onClick={() => void timers.start(config.timerSeconds, label, true)}
      />
      <button type="button" className="pg-link" onClick={() => setAsking(true)}>
        Change how long
      </button>
      <Needs>{timers.error || problem}</Needs>
      {timers.timers.map((t) => {
        const on = t.state === "running" && t.deadline > timers.now;
        return (
          <Row
            key={t.id}
            title={
              on ? `About ${timeLeft(t.deadline, timers.now)} left` : "Should have rung by now"
            }
            sub={t.label}
            onClick={() => setAbout(t)}
          />
        );
      })}
      <AskLine
        open={asking}
        title="How many minutes?"
        label="Minutes"
        inputMode="decimal"
        start={String(config.timerSeconds / 60)}
        done="Save"
        onDone={(words) => {
          const min = Number(words.replace(",", "."));
          if (!(min >= 0.1 && min <= 1440))
            return setProblem("Give me a number of minutes, up to 1440.");
          setProblem("");
          controls.changeConfig({ timerSeconds: Math.round(min * 60) });
        }}
        onClose={() => setAsking(false)}
      />
      <Sheet open={Boolean(about)} low title={about?.label ?? ""} onClose={() => setAbout(null)}>
        <Note>
          Your Clock app runs this one, so I can’t see if you stopped it there. What’s left is
          counted from when I asked for it.
        </Note>
        <Acts>
          <button type="button" className="pg-main" onClick={() => void manage()}>
            Open Clock
          </button>
          <button
            type="button"
            className="pg-second"
            onClick={() => {
              timers.dismiss(about.id);
              setAbout(null);
            }}
          >
            Hide it here
          </button>
        </Acts>
      </Sheet>
    </>
  );
}

function Write({ controls, onClose, onDone }) {
  const [text, setText] = useState(controls.config.steps);
  const over = text.length - MAX;
  const count = stepLines(text).length;
  return (
    <Sheet
      open
      title={controls.config.steps ? "Change the steps" : "Follow steps"}
      onClose={onClose}
      action={{
        label: count > 1 ? `Use these ${count} steps` : "Use this",
        go: true,
        disabled: !count || over > 0,
        onClick: () => {
          controls.changeConfig({ steps: text });
          onDone();
        },
      }}
    >
      <Voice>Put one step on each line. I read them out one at a time and keep your place.</Voice>
      <div className="pg-field st-long">
        <textarea
          rows={9}
          aria-label="Steps"
          placeholder={"Chop the onions\nFry them for five minutes\nAdd the rice"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {over > 0 && <Needs>{`That’s ${over} letters more than I can keep.`}</Needs>}
      <Note>They stay on this phone until you change them.</Note>
    </Sheet>
  );
}
