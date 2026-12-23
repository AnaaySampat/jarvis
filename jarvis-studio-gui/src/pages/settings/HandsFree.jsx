/* HandsFree.jsx — the phone's Hands-free: what can be done with the hands full (reading aloud,
   steps), and gestures for the front camera. Everything the camera does is gestures/'s; the
   desktop has GestureWorkspace.jsx instead. Shut, while the camera runs, a strip on the home
   says so and stops it. */
import { useState } from "react";
import { createPortal } from "react-dom";
import { Head, Note, Row, Switch, Value } from "../../components/page";
import Sheet from "../../components/Sheet";
import GestureGlyph from "../../gestures/GestureGlyph";
import {
  cannotRun,
  poseForAction,
  poseLabel,
  PRIMARY_ACTIONS,
  SECONDARY_ACTIONS,
} from "../../gestures/presentation";
import { usePausedWhile } from "../../gestures/usePausedWhile";
import FollowStepsPage from "./FollowSteps";
import { doesWhat, readingLine, responseName, seen, stepsLine, usesFor } from "./handWords";
import { Needs, Pick, Why } from "./parts";
import { PosesPage, PractisePage, ResponsePage, TeachPage } from "./Poses";
import ReadingPage from "./Reading";
import { Said } from "./Said";
import "./hands.css";

const PAGES = {
  root: Root,
  reading: ReadingPage,
  cooking: FollowStepsPage,
  poses: PosesPage,
  practise: PractisePage,
  response: ResponsePage,
  teach: TeachPage,
};
const QUIET = new Set(["poses", "practise", "response", "teach"]);

/** `at`: the activity it was opened on; only reading and steps have a page of their own. */
export default function HandsFree({ controls, open, at, onClose, onOpen, routines = [] }) {
  const live = controls.status.running || controls.status.starting;
  const { cursor, config, paused, practice } = controls;
  return (
    <>
      {cursor &&
        live &&
        config.mode === "hud" &&
        !paused &&
        !practice &&
        createPortal(
          <div
            aria-hidden="true"
            className="st-cursor"
            data-down={cursor.down || undefined}
            style={{ left: cursor.x, top: cursor.y }}
          />,
          document.body,
        )}
      {open ? (
        <Pages controls={controls} at={at} onClose={onClose} routines={routines} />
      ) : (
        live && <Strip controls={controls} onOpen={onOpen} />
      )}
    </>
  );
}

function Pages({ controls, at, onClose, routines }) {
  const [stack, setStack] = useState([at === "reading" || at === "cooking" ? at : "root"]);
  const back = () => (stack.length > 1 ? setStack(stack.slice(0, -1)) : onClose());
  return (
    <>
      {stack.some((s) => QUIET.has(s.split(":")[0])) && <Quiet controls={controls} />}
      {stack.map((entry, i) => {
        const [id, about] = entry.split(":");
        const Page = PAGES[id];
        return (
          <Page
            key={`${i} ${entry}`}
            controls={controls}
            routines={routines}
            about={about}
            go={(page) => setStack([...stack, page])}
            onClose={back}
          />
        );
      })}
    </>
  );
}
function Quiet({ controls }) {
  usePausedWhile(controls);
  return null;
}

function Root({ controls, go, onClose, routines }) {
  const { config, status, busy, paused, blocked, history } = controls;
  const live = status.running || status.starting;
  const uses = usesFor(config);
  const ready = controls.availability?.[config.mode];
  const watch = (on) => {
    if (!on || busy) return void controls.stop();
    controls.setPractice(false);
    controls.setPaused(false);
    void controls.start();
  };
  const activity = (mode) => {
    controls.openActivity(mode);
    go(mode);
  };
  return (
    <Sheet
      open
      title="Hands-free"
      onClose={onClose}
      action={
        status.running
          ? {
              label: paused ? "Carry on with gestures" : "Pause gestures",
              disabled: busy || blocked,
              onClick: () => controls.setPaused(!paused),
            }
          : undefined
      }
      actions={
        <Why title="Showing me your hand">
          <p>
            Prop the phone up about an arm’s length away, facing you, with light on your fingers.
            Keep your whole hand in view, and me on the screen.
          </p>
          <p>
            Hold a pose until I act, then lower your hand before the next. If I act by mistake, pick
            Deliberate under Response. If I miss you, come closer or turn to the light first.
          </p>
          <p>
            Your hand is recognised on this phone and no picture is kept, except the photos you ask
            for. The camera turns off by itself after five minutes. No gesture can say yes for you
            when I ask something.
          </p>
        </Why>
      }
    >
      <Row
        title="Read to me"
        sub={readingLine(controls)}
        data-gesture-safe="true"
        onClick={() => activity("reading")}
      />
      <Row
        title="Follow steps"
        sub={stepsLine(controls)}
        data-gesture-safe="true"
        onClick={() => activity("cooking")}
      />

      <Head>Hand gestures</Head>
      <Switch
        title="Watch for gestures"
        sub={controls.supported ? seen(controls) : "I can’t use the camera here"}
        on={live}
        disabled={!live && !busy && !controls.supported}
        onChange={watch}
      />
      {status.running && <Hold controls={controls} />}
      <Said controls={controls} />
      <Pick
        name="Used for"
        ask="What are your gestures for?"
        options={uses}
        value={config.mode}
        onPick={controls.switchMode}
      />
      {config.mode === "routines" &&
        (routines.length ? (
          <Pick
            name="Which automation"
            ask="Which one should it run?"
            options={routines.map((r) => ({ value: r.name, title: r.name }))}
            value={config.routineName}
            shown={config.routineName || "None yet"}
            needs={!config.routineName}
            onPick={(routineName) => controls.changeConfig({ routineName })}
          />
        ) : (
          <Needs>You have no automation to run yet. Make one under Automations.</Needs>
        ))}
      {ready?.ready === false && (
        <>
          <Needs>{ready.detail}</Needs>
          {ready.setup && (
            <button type="button" className="pg-link" onClick={ready.setup}>
              {ready.setupLabel}
            </button>
          )}
        </>
      )}
      <Moves controls={controls} />
      <Value name="Response" value={responseName(config)} onClick={() => go("response")} />
      <Row
        title="What each pose does"
        sub={`For ${uses.find((u) => u.value === config.mode).title.toLowerCase()}`}
        onClick={() => go("poses")}
      />
      <Row
        title="Teach me a pose"
        sub={
          config.customPoses.length
            ? `I know ${config.customPoses.map((p) => p.name).join(", ")}`
            : "One of your own, for anything I can do here"
        }
        onClick={() => go("teach")}
      />
      {history.length > 0 && <Head>Just now</Head>}
      {history.map((h) => (
        <Row key={h.id} title={doesWhat(h.action)} sub={h.summary} bad={h.state === "failed"} />
      ))}
    </Sheet>
  );
}

/** How long the pose has been held, as far as it needs to be. */
function Hold({ controls }) {
  const { recognition, paused } = controls;
  const held = paused ? 0 : Math.max(0, Math.min(1, recognition?.progress || 0));
  return (
    <span
      className="pg-meter st-hold"
      role="progressbar"
      aria-label="How long you’ve held it"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(held * 100)}
      style={{ "--p": `${held * 100}%` }}
    />
  );
}

/** What the activity in use can do, each with the hand that does it; a tap does it too. Reading
 *  and steps have their own pages for that. */
function Moves({ controls }) {
  const { config } = controls;
  if (config.mode === "reading" || config.mode === "cooking") return null;
  const actions =
    config.mode === "custom"
      ? [...new Set(Object.values(config.bindings.custom))].filter(
          (a) => a !== "none" && a !== "feedback",
        )
      : [...(PRIMARY_ACTIONS[config.mode] || []), ...(SECONDARY_ACTIONS[config.mode] || [])];
  if (!actions.length) return null;
  return (
    <>
      <div className="st-moves" role="group" aria-label="Do it by hand">
        {actions.map((action) => {
          const pose = poseForAction(config, action);
          const name =
            action === "voice.listen" && controls.listening ? "Send it" : doesWhat(action);
          return (
            <button
              key={action}
              type="button"
              data-gesture-safe="true"
              disabled={cannotRun(controls, action)}
              onClick={() => controls.act(action)}
            >
              {pose ? <GestureGlyph pose={pose} size={40} /> : <i aria-hidden="true" />}
              <span>
                {name}
                {pose && <small>{poseLabel(pose, config)}</small>}
              </span>
            </button>
          );
        })}
      </div>
      {config.mode === "photo" && !controls.status.running && (
        <Note>Turn on “Watch for gestures” first. It takes the photo.</Note>
      )}
    </>
  );
}

/** On the home while the camera runs: what it sees, and the way to stop it. */
function Strip({ controls, onOpen }) {
  const { status, paused, blocked, busy } = controls;
  return (
    <aside className="st-strip" aria-label="Watching for gestures">
      <button type="button" className="st-strip__words" onClick={() => onOpen()}>
        <i aria-hidden="true" />
        <span>{seen(controls)}</span>
      </button>
      {status.running && (
        <button
          type="button"
          disabled={blocked || busy}
          onClick={() => controls.setPaused(!paused)}
        >
          {paused ? "Carry on" : "Pause"}
        </button>
      )}
      <button type="button" className="is-stop" onClick={() => void controls.stop()}>
        Stop
      </button>
    </aside>
  );
}
