/* TvPage.jsx — the Android TV as a remote, and setting one up. Every key goes through
   `tv_control` (brain/remote/tv.ts), which checks the TV did it; the volume is the TV's own
   number, from its last answer. */
import { useState } from "react";
import Icon from "../../components/Icon";
import { Head, Note, Row, Steps, Voice } from "../../components/page";
import Sheet, { HeaderButton } from "../../components/Sheet";
import Said from "../Said";
import { useDo } from "../useDo";
import { Needs, Sure } from "../settings/parts";

const PAD = [
  ["Up", "chevronUp", "up"],
  ["Left", "chevronLeft", "left"],
  ["OK", null, "ok"],
  ["Right", "chevronRight", "right"],
  ["Down", "chevronDown", "down"],
];
/** The TV's volume is in its own steps, often 100: one at a time is a lot of pressing. */
const VOLUME_STEP = 2;
const MORE_KEYS = [
  ["Next", { do: "next" }],
  ["Previous", { do: "previous" }],
  ["Stop", { do: "stop" }],
  ["Channel up", { do: "key", target: "channel up" }],
  ["Channel down", { do: "key", target: "channel down" }],
  ["Input", { do: "key", target: "input" }],
  ["Captions", { do: "key", target: "captions" }],
  ["TV settings", { do: "key", target: "settings" }],
];

const Round = ({ icon, children, ...rest }) => (
  <button type="button" {...rest}>
    <span>
      <Icon name={icon} size={24} />
    </span>
    <span>{children}</span>
  </button>
);

export default function TvPage({ tvConfig, runAction, nav, onClose, onSetUp, onForget }) {
  const [run, said, busy] = useDo(runAction);
  const [volume, setVolume] = useState(null); // null: the TV hasn't said yet
  const [over, setOver] = useState(null); // "power" | "more" | "keys" | "forget"
  const name = tvConfig.model || "Android TV";
  const tv = (spec, opts) => run({ type: "tv_control", ...spec }, opts);
  const key = (target) => () => void tv({ do: "key", target }, { show: false });
  const louder = (way) => async () => {
    const r = await tv({ do: way, target: String(VOLUME_STEP) }, { show: false });
    const level = r.ok && /volume is (\d+)/i.exec(r.summary)?.[1];
    if (level) setVolume(Number(level));
  };
  const power = (way) => () => {
    setOver(null);
    void tv({ do: way });
  };
  return (
    <>
      <Sheet
        open
        title={name}
        onClose={onClose}
        actions={<HeaderButton icon="more" label="More" onClick={() => setOver("more")} />}
      >
        <div className="pg-remote">
          <div className="pg-pad">
            {PAD.map(([label, icon, k]) => (
              <button key={k} type="button" aria-label={label} onClick={key(k)}>
                {icon ? <Icon name={icon} size={24} /> : label}
              </button>
            ))}
          </div>
          <div className="pg-rocker">
            <button type="button" aria-label="Louder" onClick={louder("volume_up")}>
              <Icon name="plus" size={24} />
            </button>
            <div>
              {volume !== null && <output className="pg-num">{volume}</output>}
              <small>Volume</small>
            </div>
            <button type="button" aria-label="Quieter" onClick={louder("volume_down")}>
              <Icon name="minus" size={24} />
            </button>
          </div>
        </div>
        <div className="pg-round">
          <Round icon="arrowLeft" onClick={key("back")}>
            Back
          </Round>
          <Round icon="home" onClick={key("home")}>
            Home
          </Round>
          <Round icon="volumeOff" onClick={() => void tv({ do: "mute" })}>
            Mute
          </Round>
          <Round icon="power" onClick={() => setOver("power")}>
            Power
          </Round>
        </div>
        <div className="pg-round pg-round--three">
          <Round icon="rewind" onClick={key("rewind")}>
            Rewind
          </Round>
          <Round icon="playPause" onClick={() => void tv({ do: "toggle" }, { show: false })}>
            Play
          </Round>
          <Round icon="forward" onClick={key("fast forward")}>
            Forward
          </Round>
        </div>
        <Said said={said} />
        <div className="pg-g2">
          <Row title="What’s on it" disabled={busy} onClick={() => void tv({ do: "status" })} />
          <Row title="More keys" onClick={() => setOver("keys")} />
        </div>
        <Head>Or say it</Head>
        <Row
          say
          title="Play the news on the TV"
          onClick={() => nav.say("Play the news on the TV")}
        />
        <Row say title="Open YouTube on the TV" onClick={() => nav.say("Open YouTube on the TV")} />
      </Sheet>
      <Sheet open={over === "power"} low title="Power" onClose={() => setOver(null)}>
        <Row title="Turn it on" onClick={power("power_on")} />
        <Row title="Turn it off" onClick={power("power_off")} />
      </Sheet>
      <Sheet open={over === "keys"} low title="More keys" onClose={() => setOver(null)}>
        <div className="pg-keys">
          {MORE_KEYS.map(([label, spec]) => (
            <button key={label} type="button" onClick={() => void tv(spec, { show: false })}>
              {label}
            </button>
          ))}
        </div>
        <Said said={said} />
      </Sheet>
      <Sheet open={over === "more"} low title={name} onClose={() => setOver(null)}>
        <Row
          title="Change its address"
          sub={tvConfig.host}
          onClick={() => {
            setOver(null);
            onSetUp();
          }}
        />
        <Row title="Forget this TV" stop onClick={() => setOver("forget")} />
      </Sheet>
      <Sure
        open={over === "forget"}
        title="Forget this TV?"
        keep="Keep it"
        go="Forget it"
        onGo={() => {
          onForget();
          onClose();
        }}
        onClose={() => setOver(null)}
      >
        I forget its address. Nothing changes on the TV. To use it again you type the address again.
      </Sure>
    </>
  );
}

/** Its address, once. `onConnect(host)` answers `{ok, summary}` and keeps a TV that answered. */
export function TvSetUp({ tvConfig, onConnect, onClose, onDone }) {
  const [host, setHost] = useState(tvConfig?.host ?? "");
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  const connect = async () => {
    if (!host || asking) return;
    setAsking(true);
    setProblem("");
    try {
      const r = await onConnect(host);
      if (r?.ok) onDone();
      else setProblem(r?.summary || "The TV didn’t answer.");
    } catch {
      setProblem("The TV didn’t answer.");
    } finally {
      setAsking(false);
    }
  };
  return (
    <Sheet
      open
      title="Your Android TV"
      onClose={onClose}
      action={{
        label: asking ? "Asking the TV" : "Connect",
        go: true,
        disabled: !host || asking,
        onClick: () => void connect(),
      }}
    >
      <label className="pg-label" htmlFor="dv-tv">
        Its IP address
      </label>
      <div className="pg-field">
        <input
          id="dv-tv"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="192.168.0.50"
          value={host}
          onChange={(e) => setHost(e.target.value.trim())}
          onKeyDown={(e) => e.key === "Enter" && void connect()}
        />
      </div>
      <Needs>{problem}</Needs>
      {asking ? (
        <Voice>If the TV asks “Allow USB debugging?”, tick Always allow and press OK.</Voice>
      ) : (
        <Note>The TV’s Settings show it, under Network.</Note>
      )}
      <Head>The first time, on the TV</Head>
      <Steps
        steps={[
          { text: "Open Settings, Device Preferences, About" },
          { text: "Press Build 7 times" },
          { text: "In Developer options, turn on USB debugging" },
        ]}
      />
      <Note>
        Two routers at home? Type the TV’s Tailscale address too, after a comma. I use whichever
        answers.
      </Note>
    </Sheet>
  );
}
