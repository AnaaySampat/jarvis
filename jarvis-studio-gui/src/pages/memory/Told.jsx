/* Told.jsx — Memory ▸ What you told me: the user's own words about themselves, how JARVIS should
   come across, and every fact with the day it was kept. */
import { useState } from "react";
import { Acts, Choice, Head, Note, Q, Switch, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { digestEnabled, setDigestEnabled } from "../../brain/memory/digest";
import {
  ABOUT_MAX,
  PERSONALITY_MAX,
  PERSONALITY_PRESETS,
  loadProfile,
  saveProfile,
} from "../../brain/memory/profile";
import { dayWords, onDay } from "../dates";

const FACT_MAX = 300;
/** A long list opens in pieces, so the page stays quick and its end stays in reach. */
const PIECE = 40;

export default function Told({ memory, pcPaired, onForget, only }) {
  const [profile, setProfile] = useState(loadProfile);
  const [digest, setDigest] = useState(digestEnabled);
  const [editing, setEditing] = useState(null); // "about" | "manner"
  const [fact, setFact] = useState(null);
  const [room, setRoom] = useState(PIECE);

  // The newest first, as they were always listed.
  const facts = [...(memory?.facts ?? [])].reverse();
  const rows = facts.slice(0, room).map((f) => (
    <button key={f.id} type="button" className="pg-row mem-fact" onClick={() => setFact(f)}>
      <span>{f.text}</span>
      {f.ts ? <small>{dayWords(f.ts, memory.now)}</small> : null}
    </button>
  ));
  const list = (
    <>
      {rows}
      {facts.length > room && (
        <button type="button" className="pg-link" onClick={() => setRoom(facts.length)}>
          Show {facts.length - room} more
        </button>
      )}
    </>
  );
  const sheet = fact && (
    <ForgetSheet
      title={fact.text}
      note={[
        fact.ts ? `I’ve kept this since ${onDay(fact.ts, memory.now).replace(/^on /, "")}.` : "",
        `Forgetting it is permanent${pcPaired ? ", here and on your PC" : ""}.`,
      ]}
      onForget={() => onForget("fact", fact.id)}
      onClose={() => setFact(null)}
    />
  );
  if (only === "facts") {
    return (
      <>
        {facts.length > 0 && <Head>What you told me</Head>}
        {list}
        {sheet}
      </>
    );
  }

  const preset = PERSONALITY_PRESETS.find((p) => p.text === profile.personality);
  return (
    <>
      <button type="button" className="mem-own" onClick={() => setEditing("about")}>
        {profile.about ? (
          <Q>{profile.about}</Q>
        ) : (
          <span className="mem-own__none">
            Tell me about yourself
            <small>Your name, your work, who matters to you, how you like things done</small>
          </span>
        )}
      </button>
      {facts.length ? (
        list
      ) : (
        <Voice>
          Nothing else yet. Tell me here, or say <Q>remember that…</Q>
        </Voice>
      )}
      <Head>How I am with you</Head>
      <Value
        name="Personality"
        value={preset?.name ?? (profile.personality ? "In your words" : "My own manner")}
        onClick={() => setEditing("manner")}
      />
      <Switch
        title="Remember from our chats"
        sub="Once a night I keep up to five things you said, in your own words"
        on={digest}
        onChange={(on) => {
          setDigestEnabled(on);
          setDigest(on);
        }}
      />
      {editing === "about" && (
        <AboutSheet profile={profile} onSaved={setProfile} onClose={() => setEditing(null)} />
      )}
      {editing === "manner" && (
        <MannerSheet profile={profile} onSaved={setProfile} onClose={() => setEditing(null)} />
      )}
      {sheet}
    </>
  );
}

/** One thing JARVIS knows: what it is, and the way to have it forgotten. */
export function ForgetSheet({ title, note, onForget, onClose, children }) {
  return (
    <Sheet open low title={title} onClose={onClose}>
      <Note>{Array.isArray(note) ? note.filter(Boolean).join(" ") : note}</Note>
      {children}
      <Acts>
        <button type="button" className="pg-main pg-main--plain" onClick={onClose}>
          Keep it
        </button>
        <button
          type="button"
          className="pg-main pg-main--careful"
          onClick={() => {
            onForget();
            onClose();
          }}
        >
          Forget it
        </button>
      </Acts>
    </Sheet>
  );
}

/** A fact typed here is kept as the user wrote it. */
export function TellMe({ onRemember, onClose }) {
  const [text, setText] = useState("");
  const save = (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    onRemember(text.trim());
    onClose();
  };
  return (
    <Sheet open low title="What should I remember?" onClose={onClose}>
      <form onSubmit={save}>
        <label className="pg-field pg-g3">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="I’m allergic to peanuts"
            aria-label="Something to remember"
            maxLength={FACT_MAX}
            autoComplete="off"
            autoFocus
          />
        </label>
        <Acts>
          <button type="submit" className="pg-main" disabled={!text.trim()}>
            Remember it
          </button>
          <button type="button" className="pg-second" onClick={onClose}>
            Never mind
          </button>
        </Acts>
      </form>
    </Sheet>
  );
}

/** What is left of a text's room, once it's nearly full or over. */
function Room({ text, max }) {
  const left = max - text.length;
  if (left > max / 10) return null;
  return (
    <p className={`mem-room${left < 0 ? " is-over" : ""}`} aria-live="polite">
      {left < 0 ? `${-left} letters too long: the end will be cut` : `${left} letters left`}
    </p>
  );
}

function AboutSheet({ profile, onSaved, onClose }) {
  const [about, setAbout] = useState(profile.about);
  const [error, setError] = useState("");
  const save = () => {
    // The other half is read again: it may have been saved elsewhere since.
    const res = saveProfile({ ...loadProfile(), about });
    if (!res.ok) return setError(res.summary);
    onSaved(res.profile);
    onClose();
  };
  return (
    <Sheet open low title="About you, in your words" onClose={onClose}>
      <label className="pg-field pg-g3">
        <textarea
          rows={5}
          value={about}
          onChange={(e) => setAbout(e.target.value)}
          placeholder="I’m Asha, a nurse on rotating shifts. I’m vegetarian. My sister is Priya."
          aria-label="About you"
        />
      </label>
      <Room text={about} max={ABOUT_MAX} />
      <div className="pg-g3">
        <Note>
          Kept on this phone and sent to the AI model with each request. I leave it out when I
          answer someone else’s WhatsApp message.
        </Note>
      </div>
      <Problem text={error} />
      <SaveActs disabled={about === profile.about} onSave={save} onClose={onClose} />
    </Sheet>
  );
}

function MannerSheet({ profile, onSaved, onClose }) {
  const [personality, setPersonality] = useState(profile.personality);
  const [error, setError] = useState("");
  const save = () => {
    const res = saveProfile({ ...loadProfile(), personality });
    if (!res.ok) return setError(res.summary);
    onSaved(res.profile);
    onClose();
  };
  return (
    <Sheet open low title="How should I come across?" onClose={onClose}>
      <Choice
        label="Start from"
        options={[
          { value: "", title: "My own manner" },
          ...PERSONALITY_PRESETS.map((p) => ({ value: p.text, title: p.name })),
        ]}
        value={personality}
        onPick={setPersonality}
      />
      <label className="pg-field pg-g3">
        <textarea
          rows={4}
          value={personality}
          onChange={(e) => setPersonality(e.target.value)}
          placeholder="Calm, precise, lightly witty"
          aria-label="In your words"
        />
      </label>
      <Room text={personality} max={PERSONALITY_MAX} />
      <div className="pg-g3">
        <Note>
          It changes how I talk, not what I may do. I still tell you plainly when something didn’t
          work. Kept on this phone and sent to the AI model with each request.
        </Note>
      </div>
      <Problem text={error} />
      <SaveActs disabled={personality === profile.personality} onSave={save} onClose={onClose} />
    </Sheet>
  );
}

const Problem = ({ text }) =>
  text ? (
    <p className="mem-problem" role="alert">
      {text}
    </p>
  ) : null;

const SaveActs = ({ disabled, onSave, onClose }) => (
  <Acts>
    <button type="button" className="pg-main" disabled={disabled} onClick={onSave}>
      Save
    </button>
    <button type="button" className="pg-second" onClick={onClose}>
      Cancel
    </button>
  </Acts>
);
