/* Chats.jsx — what was said and what came of it: the chat that is open, the saved ones by day
   (find one, delete one or all), and the things JARVIS made. */
import { Fragment, useEffect, useState } from "react";
import { Head, Row, Voice } from "../components/page";
import Sheet, { HeaderButton } from "../components/Sheet";
import { ARTIFACT_SAVED, listArtifacts } from "../brain/artifacts";
import { stripMarkdownForSpeech } from "../brain/formatting";
import { clip } from "../hud/homeFeed";
import { MadeGrid, MadePage } from "./chats/Made";
import { clockAt, dayWords } from "./dates";
import { Sure } from "./settings/parts";
import "./chats/chats.css";

/** Two rows of pictures; the rest are one press further. */
const MADE_SHOWN = 6;
/** With fewer the list is quicker to read than to search. */
const FIND_FROM = 6;
const LINE_MAX = 90;
const TITLE_MAX = 60;

const plain = (text, max = LINE_MAX) =>
  clip(
    stripMarkdownForSpeech(text || "")
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );
/** The store cuts a title short without saying so; the first words go a little further. */
const named = (c) => plain(c?.preview || c?.title, TITLE_MAX) || "A photo";

/** The open chat as a row, or null before anything was asked in it. */
function openChat(messages) {
  const first = messages.find((m) => m.role === "user");
  if (!first) return null;
  return {
    title: plain(first.text, TITLE_MAX) || "A photo",
    line: plain(messages.filter((m) => m.role === "jarvis" && m.text).at(-1)?.text),
  };
}

function List({ onClose, nav, chat, back }) {
  const { conversations, onRefreshConversations } = chat;
  const [made, setMade] = useState([]);
  const [madeId, setMadeId] = useState(null);
  const [find, setFind] = useState("");
  const [over, setOver] = useState(null); // "more" | "all" | a chat about to go
  const [picking, setPicking] = useState(false); // choosing the one to delete
  const [now] = useState(() => Date.now());
  useEffect(() => {
    onRefreshConversations?.();
  }, [onRefreshConversations, back]);
  useEffect(() => {
    let live = true;
    const read = () =>
      void listArtifacts().then(
        (a) => live && setMade(a),
        () => {},
      );
    read();
    globalThis.addEventListener(ARTIFACT_SAVED, read);
    return () => {
      live = false;
      globalThis.removeEventListener(ARTIFACT_SAVED, read);
    };
  }, [madeId]);

  const current = openChat(chat.messages ?? []);
  const wanted = find.trim().toLowerCase();
  const shown = wanted
    ? conversations.filter((c) =>
        [c.title, c.preview, c.last].some((t) => (t || "").toLowerCase().includes(wanted)),
      )
    : conversations;
  const days = new Map();
  for (const c of shown) {
    const day = dayWords(c.ts * 1000, now) || "Before";
    days.set(day, [...(days.get(day) ?? []), c]);
  }
  const fresh = () => {
    chat.onNewChat();
    nav.home();
  };
  const press = (c) => () => {
    if (picking) return setOver(c);
    chat.onOpenConversation(c.id);
    nav.conversation();
  };
  const about = typeof over === "object" ? over : null;

  return (
    <>
      <Sheet
        open
        title={picking ? "Delete which one?" : "Chats"}
        onClose={onClose}
        onBack={picking ? () => setPicking(false) : undefined}
        actions={
          !picking && (
            <>
              {conversations.length > 0 && (
                <HeaderButton icon="more" label="More" onClick={() => setOver("more")} />
              )}
              <button type="button" className="pg-tool" onClick={fresh}>
                New chat
              </button>
            </>
          )
        }
      >
        {!current && !conversations.length && (
          <Voice>Nothing yet. What you say to me is kept here, on this phone.</Voice>
        )}
        {conversations.length >= FIND_FROM && (
          <div className="pg-field ch-find">
            <input
              type="search"
              aria-label="Find a chat"
              placeholder="Find a chat"
              autoComplete="off"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </div>
        )}
        <div className="ch-list">
          {current && !picking && !wanted && (
            <>
              <Head>Open now</Head>
              <Row time="Now" title={current.title} sub={current.line} onClick={nav.conversation} />
            </>
          )}
          {wanted && !shown.length && (
            <Voice>{`No chat with “${find.trim()}” in how it began or ended.`}</Voice>
          )}
          {[...days].map(([day, list]) => (
            <Fragment key={day}>
              <Head>{day}</Head>
              {list.map((c) => (
                <Row
                  key={c.id}
                  time={clockAt(c.ts * 1000)}
                  title={named(c)}
                  sub={plain(c.last) || "No answer came"}
                  onClick={press(c)}
                />
              ))}
            </Fragment>
          ))}
        </div>
        {!picking && !wanted && made.length > 0 && (
          <>
            <Head>Things I made for you</Head>
            <MadeGrid items={made.slice(0, MADE_SHOWN)} onOpen={setMadeId} />
            {made.length > MADE_SHOWN && (
              <button type="button" className="pg-link" onClick={nav.artifacts}>
                {`All ${made.length} of them`}
              </button>
            )}
          </>
        )}
      </Sheet>
      <Sheet open={over === "more"} low title="Your chats" onClose={() => setOver(null)}>
        <Row
          title="Delete one"
          sub="You pick which"
          onClick={() => {
            setOver(null);
            setPicking(true);
          }}
        />
        <Row title="Delete all saved chats" stop onClick={() => setOver("all")} />
      </Sheet>
      <Sure
        open={Boolean(about)}
        title={`Delete “${named(about)}”?`}
        go="Delete it"
        onGo={() => {
          chat.onDeleteConversation(about.id);
          if (conversations.length < 2) setPicking(false);
        }}
        onClose={() => setOver(null)}
      >
        {`${about?.count === 1 ? "Its one message goes" : `Its ${about?.count ?? ""} messages go`}, with what I noted about how I did it. What I made in it stays.`}
      </Sure>
      <Sure
        open={over === "all"}
        title="Delete all saved chats?"
        keep="Keep them"
        go={conversations.length === 1 ? "Delete it" : `Delete ${conversations.length} chats`}
        onGo={chat.onClearConversations}
        onClose={() => setOver(null)}
      >
        They go from this phone for good. The chat that is open now and the things I made stay.
      </Sure>
      {madeId && <MadePage id={madeId} onClose={() => setMadeId(null)} />}
    </>
  );
}

export default function Chats(props) {
  return props.open ? <List {...props} /> : null;
}
