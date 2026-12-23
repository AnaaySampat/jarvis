/* ThingsToSay.jsx — what you can ask me, as the words you would say. Pressing one puts it in the
   home's bar, to change or send. Under them the few things that are quicker by hand: what was
   copied last, a QR code, and reading or cooking with your hands full. */
import { useState } from "react";
import { Head, Note, Q, Row, Voice } from "../components/page";
import Sheet from "../components/Sheet";
import "./things.css";

/** Only what a tool does today; `needs` is what must be set up first. The straight apostrophes
 *  are what the bar gets. */
const SAYINGS = [
  [
    "On this phone",
    [
      { say: "Set a timer for 10 minutes" },
      { say: "Open YouTube" },
      { say: "Open Spotify and play lofi beats", needs: "apps" },
      { say: "Set the volume to 30%" },
      { say: "What's on my clipboard?" },
    ],
  ],
  [
    "Your day",
    [
      { say: "What's on my agenda today?" },
      { say: "Remind me at 6 pm to call Mum" },
      { say: "Next time I get home, remind me to take the parcel" },
      { say: "Will it rain tomorrow?" },
    ],
  ],
  [
    "Finding things out",
    [
      { say: "Explain how a heat pump works" },
      { say: "What's in the tech news today?" },
      { say: "Find a pharmacy near me" },
      { say: "Search the web for budget wireless earbuds" },
    ],
  ],
  [
    "You and me",
    [
      { say: "Remember that I'm allergic to peanuts" },
      { say: "What do you remember about me?" },
      { say: "Make the accent colour amber" },
    ],
  ],
  ["Your PC", [{ say: "On my PC, open Notepad", needs: "pc" }]],
];

const curly = (s) => s.replace(/'/g, "’");

export default function ThingsToSay(props) {
  return props.open ? <OpenThings {...props} /> : null;
}

function OpenThings({ onClose, nav, hud, pcPaired, runAction }) {
  const missing = {
    apps: hud?.phone?.appControlOn === false && "I need app control for this one",
    pc: !pcPaired && "Pair your PC under Devices first",
  };
  return (
    <Sheet open title="Things to say" onClose={onClose}>
      <Voice>Tap one to put it in the ask bar. I do nothing until you send it.</Voice>
      {SAYINGS.map(([head, list]) => (
        <section key={head}>
          <Head>{head}</Head>
          {list.map(({ say, needs }) => (
            <button key={say} type="button" className="pg-say" onClick={() => nav.say(say)}>
              <Q>{curly(say)}</Q>
              {needs && missing[needs] && <small className="say-needs">{missing[needs]}</small>}
            </button>
          ))}
        </section>
      ))}
      <Head>Quicker by hand</Head>
      <Copied runAction={runAction} />
      <Code runAction={runAction} />
      <Row
        title="Show me a photo or a file"
        sub="The + beside the ask bar. I need a Gemini or Vertex AI key to see it"
        onClick={nav.home}
      />
      <Head>With your hands full</Head>
      <Row
        title="Read to me"
        sub="Text you paste or photograph, with a bookmark. No AI key needed"
        onClick={() => nav.handsFree("reading")}
      />
      <Row
        title="Follow steps"
        sub="I keep your place in a recipe or a list"
        onClick={() => nav.handsFree("cooking")}
      />
      <Row
        title="Gestures"
        sub="Music, practice and poses of your own"
        onClick={() => nav.handsFree()}
      />
    </Sheet>
  );
}

/** What was copied last, shown in its place. */
function Copied({ runAction }) {
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const read = async () => {
    setBusy(true);
    try {
      setRes((await runAction({ type: "clipboard" })) ?? null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Row title="What did I copy last?" disabled={busy} onClick={read} />
      {res && (
        <p className={`say-out${res.ok === false ? " is-bad" : ""}`} role="status">
          {res.summary}
        </p>
      )}
    </>
  );
}

/** A link or some text as a code another phone can scan. */
function Code({ runAction }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [qr, setQr] = useState(null); // {imageUrl, text}
  const [error, setError] = useState("");
  const make = async (e) => {
    e.preventDefault();
    const words = text.trim();
    if (!words) return;
    const res = await runAction({ type: "qr_code", text: words });
    const made = res?.ok && res.data?.imageUrl;
    setQr(made ? { imageUrl: made, text: words } : null);
    setError(made ? "" : res?.summary || "I couldn’t make the code.");
  };
  return (
    <>
      <Row
        title="Make a QR code"
        sub="So someone can scan a link from your screen"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <form className="say-qr" onSubmit={make}>
          <label className="pg-field">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="A link or some text"
              aria-label="QR code contents"
              autoComplete="off"
            />
            <button type="submit" className="pg-link" disabled={!text.trim()}>
              Make
            </button>
          </label>
          {error && (
            <p className="say-out is-bad" role="alert">
              {error}
            </p>
          )}
          {qr && (
            <figure>
              <img src={qr.imageUrl} alt={`QR code for ${qr.text}`} width="220" height="220" />
              <figcaption>{qr.text}</figcaption>
            </figure>
          )}
          <Note>Anyone who scans it gets this link or text.</Note>
        </form>
      )}
    </>
  );
}
