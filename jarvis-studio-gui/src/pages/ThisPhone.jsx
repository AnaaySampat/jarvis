/* ThisPhone.jsx — the phone's own switches, a page over Devices. JARVIS can set these but
   Android's current values aren't read, so nothing is shown as on, off or at a level until it
   was set here and the phone said so. */
import { useState } from "react";
import Icon from "../components/Icon";
import { Head, Note, Row, Slider, Value } from "../components/page";
import Sheet from "../components/Sheet";
import Said from "./Said";
import { useDo } from "./useDo";
import "./devices/devices.css";

const DEVICE = (action, value) => ({
  type: "device",
  do: action,
  ...(value !== undefined && { value }),
});
/** [name, [[word, action], …]] */
const SETS = [
  [
    "Do Not Disturb",
    [
      ["On", "dnd_on"],
      ["Off", "dnd_off"],
    ],
  ],
  [
    "Flashlight",
    [
      ["On", "flashlight_on"],
      ["Off", "flashlight_off"],
    ],
  ],
  [
    "Auto-rotate",
    [
      ["On", "auto_rotate_on"],
      ["Off", "auto_rotate_off"],
    ],
  ],
  [
    "Ringer",
    [
      ["Sound", "ringer_normal"],
      ["Vibrate", "ringer_vibrate"],
      ["Silent", "ringer_silent"],
    ],
  ],
];
const LINK = { WIFI: "Connected", ONLINE: "Online", OFFLINE: "Not connected" };

/** A level nobody has read: flat and without a thumb until it is set. */
function Level({ name, spec, run, reads }) {
  const [value, setValue] = useState(null);
  const [known, setKnown] = useState(false);
  const done = async (v) => {
    const r = await run(spec(v), { show: false });
    const said = r.ok && reads?.exec(r.summary)?.[1];
    setKnown(r.ok);
    setValue(r.ok ? Number(said || v) : null);
  };
  return (
    <div className={value === null ? "dv-unset" : undefined}>
      <Slider
        name={name}
        value={value ?? 0}
        shown={value === null ? "Slide to set" : `${value}%`}
        onChange={(v) => {
          setValue(v);
          setKnown(false);
        }}
        onDone={(v) => value !== null && !known && void done(v)}
      />
    </div>
  );
}

/** Two or three words to press; the one that took is marked. */
function Pick({ name, options, run }) {
  const [on, setOn] = useState(null);
  return (
    <div className="dv-pick" role="group" aria-label={name}>
      <span>{name}</span>
      <span className="dv-pick__set">
        {options.map(([word, action]) => (
          <button
            key={action}
            type="button"
            aria-label={`${name} ${word.toLowerCase()}`}
            aria-pressed={on === action}
            onClick={async () => {
              const r = await run(DEVICE(action), { show: false });
              if (r.ok) setOn(action);
            }}
          >
            {word}
          </button>
        ))}
      </span>
    </div>
  );
}

/** What was pressed and, right under it, what came of it. */
function Levels({ runAction }) {
  const [run, said] = useDo(runAction);
  return (
    <>
      <Level
        name="Volume"
        reads={/(\d+)%/}
        run={run}
        spec={(level) => ({ type: "set_volume", level })}
      />
      <Level name="Brightness" run={run} spec={(v) => DEVICE("brightness", v)} />
      <Said said={said} />
    </>
  );
}
function Switches({ runAction }) {
  const [run, said] = useDo(runAction);
  return (
    <div className="pg-g2">
      {SETS.map(([name, options]) => (
        <Pick key={name} name={name} options={options} run={run} />
      ))}
      <Said said={said} />
    </div>
  );
}
function Playing({ runAction }) {
  const [run, said] = useDo(runAction);
  return (
    <>
      <Head>What’s playing</Head>
      <div className="pg-round pg-round--three dv-play">
        {[
          ["Previous", "previous", "media_previous"],
          ["Play", "playPause", "media_play_pause"],
          ["Next", "next", "media_next"],
        ].map(([word, icon, action]) => (
          <button key={action} type="button" onClick={() => void run(DEVICE(action))}>
            <span>
              <Icon name={icon} size={24} />
            </span>
            <span>{word}</span>
          </button>
        ))}
      </div>
      <Said said={said} />
    </>
  );
}

function Phone({ onClose, runAction, d, appControlOn, onOpenAppControl }) {
  const [run, said] = useDo(runAction);
  const android = (target) => () => void run({ type: "system", target }, { show: false });
  return (
    <Sheet open title="This phone" onClose={onClose}>
      <Levels runAction={runAction} />
      <Switches runAction={runAction} />
      <Playing runAction={runAction} />
      <div className="pg-g2">
        <Row
          title="Mute media"
          sub="Music and videos go silent. Calls and alarms still ring."
          onClick={() => void run({ type: "power", command: "mute" })}
        />
        <Row title="Automatic brightness" onClick={() => void run(DEVICE("brightness", -1))} />
        <Row title="Lock the screen" onClick={() => void run(DEVICE("lock_screen"))} />
      </div>
      <Said said={said} />
      <Head>Opens Android’s own page</Head>
      <Value
        name="Wi-Fi"
        value={LINK[d?.linkLabel] ?? "On mobile data"}
        onClick={android("wifi")}
      />
      <Row title="Bluetooth" onClick={android("bluetooth")} />
      <Row title="Sound" onClick={android("sound")} />
      <Value
        name="Battery"
        value={
          d?.batteryPct == null
            ? "Not known"
            : `${d.batteryPct}%${d.charging ? ", charging" : d.remaining ? `, ${d.remaining}` : ""}`
        }
        onClick={android("battery")}
      />
      <Row title="All settings" onClick={android("settings")} />
      <Value
        name="App control"
        value={appControlOn == null ? "" : appControlOn ? "On" : "Off"}
        needs={appControlOn === false}
        onClick={() => {
          onClose();
          if (onOpenAppControl) onOpenAppControl();
          else void run({ type: "open_a11y_settings" });
        }}
      />
      <Note>Android doesn’t let an app restart or shut down the phone.</Note>
    </Sheet>
  );
}

export default function ThisPhone(props) {
  return props.open ? <Phone {...props} /> : null;
}
