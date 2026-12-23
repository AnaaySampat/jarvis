/* Poses.jsx — the hand shapes: what each does for what gestures are used for now, trying one with
   nothing happening, and teaching a new one. While these are open gestures do nothing
   (gestures/usePausedWhile.js). */
import { useState } from "react";
import { Choice, Head, Note, Row, Slider, Switch, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { defaults, POSES } from "../../gestures/engine";
import GestureGlyph from "../../gestures/GestureGlyph";
import {
  POSE_HELP,
  poseLabel,
  relevantActions,
  RESPONSE_PRESETS,
} from "../../gestures/presentation";
import { ALL_ACTIONS, doesWhat, responseName, seen, usesFor } from "./handWords";
import { Needs, Pick, Sure } from "./parts";
import { Said } from "./Said";
import { useSettled } from "./saving";

const on = (controls) => controls.status.running || controls.status.starting;
const Hand = ({ pose }) => (
  <span className="st-hand">
    <GestureGlyph pose={pose} size={44} />
  </span>
);
const options = (actions) => actions.map((a) => ({ value: a, title: doesWhat(a) }));

export function PosesPage({ controls, go, onClose }) {
  const { config } = controls;
  const [all, setAll] = useState(false);
  const [about, setAbout] = useState("");
  const [more, setMore] = useState(false);
  const [resetting, setResetting] = useState(false);
  const does = config.bindings[config.mode];
  const names = [...POSES, ...config.customPoses.map((p) => p.id)];
  const used = names.filter((p) => does[p] && !["none", "feedback"].includes(does[p]));
  const bind = (action) => {
    controls.changeConfig((now) => ({
      bindings: { ...now.bindings, [now.mode]: { ...now.bindings[now.mode], [about]: action } },
    }));
    setAbout("");
  };
  const offered = [...new Set([does[about], ...relevantActions(config.mode)])].filter(Boolean);
  const actions = more ? [...offered, ...ALL_ACTIONS.filter((a) => !offered.includes(a))] : offered;
  const use = usesFor(config).find((u) => u.value === config.mode);
  return (
    <Sheet open title="What each pose does" onClose={onClose}>
      <Voice>{`For ${use.title.toLowerCase()}. Press one to change it or try it.`}</Voice>
      <div className="pg-g2">
        {(all ? names : used).map((pose) => (
          <Row
            key={pose}
            thing={<Hand pose={pose} />}
            title={poseLabel(pose, config)}
            sub={doesWhat(does[pose] || "none")}
            onClick={() => {
              setMore(false);
              setAbout(pose);
            }}
          />
        ))}
        <Row
          thing={<Hand pose="FIST" />}
          title={poseLabel("FIST", config)}
          sub="Turns the camera off, always"
        />
      </div>
      {(all || used.length < names.length) && (
        <button type="button" className="pg-link" onClick={() => setAll(!all)}>
          {all ? "Only the ones that do something" : "Show the other poses"}
        </button>
      )}
      <br />
      <button type="button" className="pg-link pg-link--stop" onClick={() => setResetting(true)}>
        Put these back as they were
      </button>
      <Sheet
        open={Boolean(about)}
        low
        title={about ? poseLabel(about, config) : ""}
        onClose={() => setAbout("")}
      >
        {POSE_HELP[about] && <Note>{POSE_HELP[about]}</Note>}
        <button
          type="button"
          className="pg-link"
          disabled={!controls.supported}
          onClick={() => {
            const pose = about;
            setAbout("");
            go(`practise:${pose}`);
          }}
        >
          Try it, with nothing happening
        </button>
        <Choice
          label="What it does"
          options={options(actions)}
          value={does[about] || "none"}
          onPick={bind}
        />
        {!more && (
          <button type="button" className="pg-link" onClick={() => setMore(true)}>
            Something else
          </button>
        )}
      </Sheet>
      <Sure
        open={resetting}
        title="Put these back as they were?"
        keep="Keep mine"
        go="Put them back"
        onGo={() =>
          controls.changeConfig((now) => ({
            bindings: { ...now.bindings, [now.mode]: defaults().bindings[now.mode] },
          }))
        }
        onClose={() => setResetting(false)}
      >
        {`Only for ${use.title.toLowerCase()}. What poses do for other things stays, and so do the poses you taught me.`}
      </Sure>
    </Sheet>
  );
}

/** One pose, tried in front of the camera; nothing it is bound to happens. */
export function PractisePage({ controls, about: pose, onClose }) {
  const { config, status, practicePassed } = controls;
  const live = on(controls);
  const start = () => {
    controls.setPractice(true);
    controls.setPracticeTarget(pose);
    if (!live) void controls.start();
  };
  const passed = practicePassed.includes(pose);
  const stop = () => {
    controls.setPractice(false);
    controls.setPaused(true);
    onClose();
  };
  return (
    <Sheet
      open
      title={poseLabel(pose, config)}
      onClose={stop}
      action={
        live && controls.practice
          ? { label: "Try it again", disabled: !passed, onClick: start }
          : { label: "Start the camera", go: true, disabled: controls.busy, onClick: start }
      }
    >
      <div className="st-try" data-passed={passed || undefined}>
        <GestureGlyph pose={pose} size={168} />
      </div>
      <h2 className="pg-title" role="status">
        {passed
          ? "That’s it. I saw it."
          : live && controls.practice
            ? seen(controls)
            : "Prop up the phone and face it"}
      </h2>
      <Voice>{POSE_HELP[pose] ?? "Hold your hand the way you taught me."}</Voice>
      <div className="st-notes">
        <Note>
          {status.running
            ? "Nothing happens while you try. Lower your hand between two goes."
            : "About an arm’s length away, with light on your fingers and your whole hand in view."}
        </Note>
      </div>
      <Said controls={controls} />
    </Sheet>
  );
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

export function ResponsePage({ controls, onClose }) {
  const { config } = controls;
  const live = on(controls);
  const change = controls.changeConfig;
  const [hold, setHold] = useSettled(config.holdMs, (holdMs) => change({ holdMs }));
  const [rest, setRest] = useSettled(config.releaseMs, (releaseMs) => change({ releaseMs }));
  const [sure, setSure] = useSettled(Math.round(config.confidence * 100), (n) =>
    change({ confidence: n / 100 }),
  );
  const name = responseName(config);
  return (
    <Sheet
      open
      title="Response"
      onClose={onClose}
      action={
        live
          ? {
              label: "Turn the camera off",
              disabled: controls.busy,
              onClick: () => void controls.stop(),
            }
          : undefined
      }
    >
      {live && <Needs>I can’t change this while the camera is on.</Needs>}
      <fieldset className="st-set" disabled={live}>
        <Choice
          label="Response"
          options={RESPONSE_PRESETS.map((p) => ({ value: p.name, title: p.name, sub: p.detail }))}
          value={name}
          onPick={(n) => {
            const { holdMs, releaseMs, confidence } = RESPONSE_PRESETS.find((p) => p.name === n);
            change({ holdMs, releaseMs, confidence });
          }}
        />
        <Head>Or set it yourself</Head>
        <Slider
          name="Hold a pose for"
          min={200}
          max={2000}
          step={100}
          value={hold}
          shown={seconds(hold)}
          onChange={setHold}
        />
        <Slider
          name="Hand down between two"
          min={200}
          max={1500}
          step={100}
          value={rest}
          shown={seconds(rest)}
          onChange={setRest}
        />
        <Slider
          name="How sure I must be"
          min={65}
          max={98}
          value={sure}
          shown={`${sure}%`}
          note="Higher, and I act by mistake less often but miss more."
          onChange={setSure}
        />
        <Switch
          title="Like a mirror"
          sub="Swipe left, and it goes to your left"
          on={config.mirror}
          disabled={live}
          onChange={(mirror) => change({ mirror })}
        />
      </fieldset>
    </Sheet>
  );
}

export function TeachPage({ controls, go, onClose }) {
  const { config, calibration, calibrating, status } = controls;
  const [name, setName] = useState("");
  const [action, setAction] = useState("media.toggle");
  const [about, setAbout] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const live = on(controls);
  const mine = config.customPoses;
  const full = mine.length >= 12;
  const saved = calibration?.phase === "saved" ? calibration : null;
  // The words go once they are a pose's.
  const [cleared, setCleared] = useState(null);
  if (saved && cleared !== saved.poseId) {
    setCleared(saved.poseId);
    setName("");
  }
  const capture = () => {
    controls.setPractice(true);
    controls.calibrate(name, action);
  };
  const begin = () => {
    controls.setPractice(true);
    void controls.start();
  };
  return (
    <Sheet
      open
      title="Teach me a pose"
      onClose={onClose}
      action={
        calibrating
          ? { label: "Cancel", onClick: controls.cancelCalibration }
          : !status.running
            ? {
                label: status.starting ? "Opening the camera…" : "Start the camera",
                disabled: controls.busy || !controls.supported || full,
                onClick: begin,
              }
            : {
                label: "Learn it now",
                go: true,
                disabled: !name.trim() || full,
                onClick: capture,
              }
      }
    >
      {calibrating ? (
        <div className="st-learn" role="status">
          <b className="pg-num">
            {calibration.phase === "prepare"
              ? calibration.remaining
              : `${calibration.samples} of 8`}
          </b>
          <Voice>
            {calibration.phase === "prepare"
              ? "Get your hand ready where I can see all of it."
              : "Hold it still."}
          </Voice>
          <span
            className="pg-meter"
            style={{ "--p": `${((calibration.samples || 0) / 8) * 100}%` }}
          />
        </div>
      ) : (
        <>
          <Voice>
            Hold your hand in a shape of your own. You get three seconds to be ready, then I look at
            it eight times.
          </Voice>
          {calibration?.phase === "error" && <Needs>{calibration.message}</Needs>}
          {saved && (
            <Row
              title={`I know “${saved.name}” now`}
              sub="Try it, with nothing happening"
              onClick={() => {
                controls.switchMode("custom");
                go(`practise:${saved.poseId}`);
              }}
            />
          )}
          <label className="pg-label" htmlFor="st-pose">
            What do you call it?
          </label>
          <div className="pg-field">
            <input
              id="st-pose"
              autoComplete="off"
              maxLength={40}
              placeholder="Pinky up"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Pick
            name="What it does"
            ask="What should it do?"
            options={options(ALL_ACTIONS)}
            value={action}
            onPick={setAction}
          />
          <Note>
            {full
              ? "Twelve is as many as I can keep. Delete one to make room."
              : status.running && !name.trim()
                ? "Give it a name first."
                : "I keep how your fingers stand to each other, never a picture. Not a fist: that turns the camera off."}
          </Note>
        </>
      )}
      <Said controls={controls} />
      {mine.length > 0 && !calibrating && (
        <>
          <Head>You taught me</Head>
          {mine.map((p) => (
            <Row
              key={p.id}
              title={p.name}
              sub={doesWhat(config.bindings.custom[p.id] || "none")}
              onClick={() => setAbout(p)}
            />
          ))}
          {config.mode !== "custom" && (
            <button
              type="button"
              className="pg-link"
              onClick={() => {
                controls.switchMode("custom");
                onClose();
              }}
            >
              Use my own poses
            </button>
          )}
        </>
      )}
      <Sheet open={Boolean(about)} low title={about?.name ?? ""} onClose={() => setAbout(null)}>
        <Row
          title="Try it"
          sub="With nothing happening"
          onClick={() => {
            controls.switchMode("custom");
            go(`practise:${about.id}`);
            setAbout(null);
          }}
        />
        <Row
          title="Delete it"
          sub={live ? "Turn the camera off first" : undefined}
          stop
          disabled={live}
          onClick={() => {
            setDeleting(about);
            setAbout(null);
          }}
        />
      </Sheet>
      <Sure
        open={Boolean(deleting)}
        title={`Forget “${deleting?.name}”?`}
        go="Forget it"
        onGo={() => controls.removePose(deleting.id)}
        onClose={() => setDeleting(null)}
      >
        The shape goes for good, and what it did with it. You’d have to show me again.
      </Sure>
    </Sheet>
  );
}
