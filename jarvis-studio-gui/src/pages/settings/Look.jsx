/* Look.jsx — how JARVIS looks, shown on itself: the orb in the middle takes the colour that is
   picked round it, on the background that is picked. Changes apply at once. */
import { useLayoutEffect, useRef, useState } from "react";
import { Acts, Note, Row, Switch, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import {
  isLook,
  readThemeFile,
  saveThemeFile,
  shrinkImage,
  useLivePatch,
} from "../../components/look";
import Icon from "../../components/Icon";
import HomeOrb from "../../hud/homeOrb/HomeOrb";
import { readable } from "../../hud/homeOrb/colour";
import Reactor from "../../hud/Reactor";
import { setPetEnabled } from "../../pet/pet";
import { usePetEnabled, usePetIdentity } from "../../pet/usePet";
import BlipPage from "./BlipPage";
import { backgroundOf, backgrounds, cardsOn, COLOURS, colourName } from "./lookNames";
import { AskLine, Needs, Pick, Sure } from "./parts";

const ground = (s) => {
  const [id] = backgroundOf(s);
  return {
    "data-ground": id === "3d" && s.core === "reactor" ? "depth" : id,
    style: id === "image" && s.image ? { backgroundImage: `url("${s.image}")` } : undefined,
  };
};

/** JARVIS in the middle, the colours round it. */
function Wheel({ s, onPick }) {
  const box = useRef(null);
  const [x, setX] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setX((box.current?.clientWidth ?? 0) / 2);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const accent = s.accent.toLowerCase();
  const reactor = s.core === "reactor";
  return (
    <div ref={box} className="st-look" {...ground(s)}>
      {reactor ? (
        <div className="st-reactor" aria-hidden="true" style={{ "--ac": s.accent, "--glow": 0.7 }}>
          <Reactor status="idle" label="" rgb={s.rgb} />
        </div>
      ) : (
        <HomeOrb place={x ? { x, y: 138, r: 72 } : null} accent={s.accent} />
      )}
      <div className="pg-wheel" role="radiogroup" aria-label="Colour">
        {COLOURS.map((c, i) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={c.accent === accent}
            aria-label={c.name}
            style={{ "--c": readable(c.accent), "--a": `${i * 30}deg` }}
            onClick={() => onPick({ accent: c.accent, accent2: c.accent2 })}
          />
        ))}
      </div>
    </div>
  );
}

/** The backgrounds, each drawn as it is. */
function Backgrounds({ s, open, onClose, onPatch }) {
  const picture = useRef(null);
  const [problem, setProblem] = useState("");
  const [now] = backgroundOf(s);
  const choose = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      onPatch({ background: "image", image: await shrinkImage(file) });
      setProblem("");
    } catch {
      setProblem("I couldn’t open that picture. Try a JPEG or a PNG.");
    }
  };
  return (
    <Sheet open={open} low title="Background" onClose={onClose}>
      <div className="st-grounds" role="radiogroup" aria-label="Background">
        {backgrounds(s.core === "reactor").map(([id, name]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={id === now}
            onClick={() =>
              id === "image" && !s.image ? picture.current?.click() : onPatch({ background: id })
            }
          >
            <span className="st-ground" {...ground({ ...s, background: id })}>
              {id === "image" && !s.image && <Icon name="plus" size={22} />}
            </span>
            {name}
          </button>
        ))}
      </div>
      {s.image && (
        <button type="button" className="pg-link" onClick={() => picture.current?.click()}>
          Choose another picture
        </button>
      )}
      <Needs>{problem}</Needs>
      <input
        ref={picture}
        type="file"
        accept="image/*"
        hidden
        aria-label="Picture"
        onChange={(e) => void choose(e)}
      />
    </Sheet>
  );
}

/** Looks the user kept, and ones that came as a file. */
function SavedLooks({ s, open, onClose, onPatch }) {
  const file = useRef(null);
  const [naming, setNaming] = useState(false);
  const [about, setAbout] = useState("");
  const [deleting, setDeleting] = useState("");
  const [problem, setProblem] = useState("");
  const saved = s.presets || [];
  const look = saved.find((p) => p.name === about);
  const take = async (e) => {
    const picked = e.target.files?.[0];
    e.target.value = "";
    if (!picked) return;
    try {
      onPatch({ import_preset: await readThemeFile(picked) });
      setProblem("");
    } catch {
      setProblem("That file isn’t a look of mine.");
    }
  };
  return (
    <Sheet
      open={open}
      title="Saved looks"
      onClose={onClose}
      action={{ label: "Save this look", onClick: () => setNaming(true) }}
    >
      {!saved.length && (
        <Voice>None yet. Set me up the way you like, then save it here to come back to it.</Voice>
      )}
      {saved.map((p) => (
        <Row
          key={p.name}
          thing={
            <span className="st-saved" {...ground(p)}>
              <i
                data-core={p.core}
                style={{ "--c": readable(p.accent), "--c2": readable(p.accent2 || p.accent) }}
              />
            </span>
          }
          title={p.name}
          sub={
            isLook(s, p) ? "On now" : `${colourName(p.accent)}, ${backgroundOf(p)[1].toLowerCase()}`
          }
          onClick={() => setAbout(p.name)}
        />
      ))}
      <button type="button" className="pg-link" onClick={() => file.current?.click()}>
        Import one from a file
      </button>
      <Needs>{problem}</Needs>
      <input
        ref={file}
        type="file"
        // A look shared from the phone travels as text/plain (ArtifactViewer.share), and the file
        // it was saved as can keep that type: let it be picked.
        accept=".json,application/json,text/plain"
        hidden
        aria-label="Look"
        onChange={(e) => void take(e)}
      />
      <AskLine
        open={naming}
        title="What do you call it?"
        note="One with the same name is replaced."
        label="Name"
        placeholder="Evening"
        done="Save"
        onDone={(name) => onPatch({ save_preset: name })}
        onClose={() => setNaming(false)}
      />
      <Sheet open={Boolean(look)} low title={about} onClose={() => setAbout("")}>
        <Acts>
          <button
            type="button"
            className="pg-main"
            onClick={() => {
              onPatch({ preset: about });
              setAbout("");
            }}
          >
            Use it
          </button>
        </Acts>
        <Row title="Share it as a file" onClick={() => void saveThemeFile(look)} />
        <Row
          title="Delete it"
          stop
          onClick={() => {
            setDeleting(about);
            setAbout("");
          }}
        />
      </Sheet>
      <Sure
        open={Boolean(deleting)}
        title={`Delete “${deleting}”?`}
        go="Delete it"
        onGo={() => onPatch({ delete_preset: deleting })}
        onClose={() => setDeleting("")}
      >
        Only the saved look goes. What you see now stays as it is.
      </Sure>
    </Sheet>
  );
}

/** Any colour, from Android's own picker. The second one only colours the cards. */
function ExactColour({ s, cards, live }) {
  const field = (key, name) => (
    <label className="pg-row pg-kv st-exact">
      <span>{name}</span>
      <input
        type="color"
        value={(s[key] || "#6fe9ff").toLowerCase()}
        onChange={(e) => live({ [key]: e.target.value })}
      />
    </label>
  );
  return (
    <>
      {field("accent", "Main colour")}
      {cards && field("accent2", "Second colour, on the cards")}
    </>
  );
}

const SHAPES = [
  { value: "modern", title: "The orb" },
  {
    value: "ironman",
    title: "Iron Man’s reactor",
    sub: "Changes the lettering, the corners and the dials too",
  },
];
const LETTERS = [
  { value: "clean", title: "Plain" },
  { value: "hud", title: "Cockpit", sub: "Like the display in a helmet" },
];

export default function LookPage({ screen, onClose, onPatch, onReplayIntro }) {
  const [s, live] = useLivePatch(screen, onPatch);
  const [asking, setAsking] = useState(""); // which sheet is open
  const close = () => setAsking("");
  const blip = usePetEnabled();
  const pet = usePetIdentity();
  const cards = cardsOn(s.panels);
  const saved = s.presets?.length ?? 0;
  return (
    <Sheet open title="Look" onClose={onClose}>
      <Wheel s={s} onPick={onPatch} />
      <Value name="Colour" value={colourName(s.accent)} onClick={() => setAsking("colour")} />
      <Pick
        name="Centrepiece"
        ask="What should I look like?"
        options={SHAPES}
        value={s.core === "reactor" ? "ironman" : "modern"}
        onPick={(style) => onPatch({ style })}
      />
      <Value name="Background" value={backgroundOf(s)[1]} onClick={() => setAsking("ground")} />
      <Pick
        name="Lettering on the home"
        ask="Lettering on the home"
        options={LETTERS}
        value={s.font === "hud" ? "hud" : "clean"}
        onPick={(font) => onPatch({ font })}
      />
      <Switch
        title={`${pet.name} on the home`}
        sub="Sits on the ask bar"
        on={blip}
        onChange={setPetEnabled}
      />
      <Row
        title={`Meet ${pet.name}`}
        sub="Yours looks like no other"
        onClick={() => setAsking("blip")}
      />
      <Value
        name="Saved looks"
        value={saved ? String(saved) : "None"}
        onClick={() => setAsking("saved")}
      />
      {cards.length > 0 && (
        <Row
          title="Cards under the home"
          sub={cards.map(([, name]) => name).join(", ")}
          onClick={() => setAsking("cards")}
        />
      )}
      <Row title="Show me around" sub="The introduction again" onClick={onReplayIntro} />
      <button type="button" className="pg-link pg-link--stop" onClick={() => setAsking("reset")}>
        Reset to defaults
      </button>

      <Sheet open={asking === "colour"} low title="Any colour you like" onClose={close}>
        <Note>Pick one on the ring, or mix your own here.</Note>
        <ExactColour s={s} cards={cards.length > 0} live={live} />
      </Sheet>
      <Backgrounds s={s} open={asking === "ground"} onClose={close} onPatch={onPatch} />
      <SavedLooks s={s} open={asking === "saved"} onClose={close} onPatch={onPatch} />
      <Sheet open={asking === "cards"} low title="Cards under the home" onClose={close}>
        <Note>Ask me for one, like “show the battery card”, and it comes back.</Note>
        {cards.map(([id, name]) => (
          <Switch key={id} title={name} on onChange={() => onPatch({ panels: { [id]: false } })} />
        ))}
      </Sheet>
      <BlipPage open={asking === "blip"} onClose={close} />
      <Sure
        open={asking === "reset"}
        title="Back to how I looked at first?"
        keep="Keep this look"
        go="Reset"
        onGo={() => onPatch({ reset: true })}
        onClose={close}
      >
        Colour, background, centrepiece and lettering go back. Your saved looks stay.
      </Sure>
    </Sheet>
  );
}
