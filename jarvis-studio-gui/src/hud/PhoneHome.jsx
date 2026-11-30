/* PhoneHome.jsx — the phone's home screen. JARVIS speaks in sentences (a greeting and the
   weather) instead of showing widgets, offers a few things to try, and answers what you
   just asked right here, in large type. The orb is the talk button, in the bar at the
   bottom (Composer), under your thumb. Cyan only ever means JARVIS: the orb, and the glow
   that rises from the bar while it listens. */
import { useRef, useState } from "react";
import Icon from "../components/Icon";
import Sheet from "../components/Sheet";
import ResponseRenderer from "../components/ResponseRenderer";
import { stripMarkdownForSpeech } from "../brain/formatting";
import { greeting, runRoutine, weatherLine } from "./homeData";
import "../components/mobile-app-bar.css";
import "./phone-home.css";

const plain = (text) =>
  stripMarkdownForSpeech(text || "")
    .replace(/\s+/g, " ")
    .trim();

// Ones that run at once with no AI model, no key and no app control (directCommands.ts),
// so a first tap works on a fresh install.
const STARTERS = [
  { text: "Turn on the flashlight", icon: "sun" },
  { text: "Set a timer for 5 minutes", icon: "hourglass" },
  { text: "Open YouTube", icon: "video" },
];

const BUSY_LINE = {
  listening: "Listening…",
  thinking: "Thinking…",
  working: "Working on it…",
  speaking: "Speaking…",
};

/** The request asked since this screen opened, and its answer once there is one. A chat
 *  restored at launch, a new chat or a reset replaces the whole list (its first message
 *  changes); a request only appends to it (its message and the reply, two at most). So
 *  home opens on the greeting, not on yesterday's answer. Status can't mark the start: an
 *  instant command answers without it ever leaving idle. */
function useExchange(messages) {
  const [seen, setSeen] = useState({ first: messages[0], since: messages.length });
  let { since } = seen;
  if (messages[0] !== seen.first) {
    const appended = seen.first === undefined && messages.length <= 2;
    since = appended ? 0 : messages.length;
    setSeen({ first: messages[0], since });
  }
  const clear = () => setSeen({ first: messages[0], since: messages.length });
  let q = -1;
  for (let i = messages.length - 1; i >= since; i--) {
    if (messages[i].role === "user") {
      q = i;
      break;
    }
  }
  if (q < 0) return { exchange: null, clear };
  const a = messages.slice(q + 1).findLast((m) => m.role === "jarvis") ?? null;
  return { exchange: { q: messages[q], a }, clear };
}

export default function PhoneHome({
  status,
  messages = [],
  weather,
  schedule,
  toFix = [],
  routines = [],
  onAsk,
  onSend,
  runAction,
  onOpenChat,
  agentRow,
  activeGoal,
}) {
  const { exchange, clear } = useExchange(messages);
  const listening = status === "listening";

  if (exchange) {
    const answer = exchange.a;
    const said = answer ? plain(answer.text) : "";
    const size = said.length <= 80 ? "short" : said.length <= 220 ? "medium" : "long";
    return (
      <section className="ph ph--answer" aria-label="JARVIS">
        <p className="ph-q">{plain(exchange.q.text)}</p>
        {answer && (said || answer.actions?.length) ? (
          <div className={`ph-a ph-a--${size}`} aria-live="polite">
            <ResponseRenderer text={answer.text} actions={answer.actions} runAction={runAction} />
          </div>
        ) : (
          <p className="ph-wait" role="status">
            {(status === "working" && activeGoal) || BUSY_LINE[status] || "Thinking…"}
          </p>
        )}
        {answer && status === "idle" && (
          <div className="ph-after">
            <button type="button" onClick={onOpenChat}>
              Open chat
            </button>
            <button type="button" onClick={clear}>
              Clear
            </button>
          </div>
        )}
      </section>
    );
  }

  const next = (schedule || []).find((it) => it.now) || (schedule || []).find((it) => !it.done);
  const tries = [
    ...routines.slice(0, 2).map((r) => ({
      text: r.name.charAt(0).toUpperCase() + r.name.slice(1),
      icon: "play",
      run: () => runRoutine(runAction, onSend, r.name),
    })),
    ...STARTERS.map((s) => ({ ...s, run: () => onAsk(s.text) })),
  ].slice(0, 3);

  return (
    <section className={`ph${listening ? " ph--hushed" : ""}`} aria-label="JARVIS">
      <h1 className="ph-hello">
        {greeting(new Date().getHours())}.
        <span className="ph-brief">{weatherLine(weather) || "What can I do for you?"}</span>
      </h1>
      {(toFix.length > 0 || next) && (
        <div className="ph-notes">
          {toFix.map((r) => (
            <button
              key={r.label}
              type="button"
              className="ph-note ph-note--fix"
              onClick={r.onClick}
            >
              <span className="ph-note-dot" aria-hidden="true" />
              <span className="ph-note-text">{r.need || `${r.label}: ${r.value}`}</span>
              <span className="ph-note-go">{r.go || "Fix"}</span>
            </button>
          ))}
          {next && (
            <p className="ph-note">
              <Icon name="calendar" size={16} />
              <span className="ph-note-text">
                {next.task}
                {next.time ? `, ${next.time}` : ""}
              </span>
            </p>
          )}
        </div>
      )}
      {agentRow}
      <ul className="ph-try" aria-label="Things to try">
        {tries.map((t) => (
          <li key={t.text}>
            <button type="button" onClick={t.run}>
              <Icon name={t.icon} size={18} />
              {t.text}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* The one bar to type or talk. The orb is the talk button (tap again to send now); it
   becomes Send once something is typed, and Stop while JARVIS is busy. The + holds what
   goes with a request (a photo, a web search) and the routines, one tap to run. */
export function Composer({
  Core,
  rgb,
  status,
  busy,
  wakeOn,
  placeholder,
  onSend,
  onListen,
  onStop,
  more,
}) {
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(false);
  const [page, setPage] = useState(null); // null: the menu itself; "routines"
  const closeMenu = () => {
    setMenu(false);
    setPage(null);
  };
  const fileRef = useRef(null);
  const typed = Boolean(text.trim());
  const submit = (e) => {
    e.preventDefault();
    if (!typed) return;
    onSend(text.trim());
    setText("");
  };
  const pickPhoto = (e) => {
    const file = e.target.files?.[0];
    if (file) more.onPhoto(file, text.trim());
    setText("");
    e.target.value = ""; // the same photo can be picked again
  };
  // Every row closes the menu first, so what it starts is what you see.
  const then = (run) => () => {
    closeMenu();
    run();
  };
  const choosePhoto = () => {
    closeMenu();
    fileRef.current?.click();
  };
  // The bar names the state only where nothing else on screen does: the answer area says
  // Thinking… for a request asked here; a phone task started elsewhere has no such line.
  const hint =
    status === "listening"
      ? BUSY_LINE.listening
      : busy && status === "idle"
        ? BUSY_LINE.working
        : more?.searchNext
          ? "Search the web for…"
          : placeholder || (wakeOn ? "Ask, or say “Hey Jarvis”" : "Ask JARVIS");
  return (
    <div className={`ph-bar ph-bar--${busy && status === "idle" ? "working" : status}`}>
      <span className="ph-glow" aria-hidden="true" />
      <form className="ph-field" onSubmit={submit}>
        {more && (
          <button
            type="button"
            className="ph-more"
            aria-label="More: photo or file, web search, routines"
            aria-haspopup="dialog"
            aria-expanded={menu}
            onClick={() => setMenu(true)}
          >
            <Icon name="plus" size={22} strokeWidth={1.8} />
          </button>
        )}
        {more?.searchNext && (
          <button
            type="button"
            className="ph-chip"
            aria-label="Web search on for the next request. Turn it off"
            onClick={() => more.onSearchNext(false)}
          >
            <Icon name="globe" size={15} />
            Web
            <Icon name="close" size={13} />
          </button>
        )}
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={hint}
          aria-label="Ask JARVIS"
          enterKeyHint="send"
        />
        {typed ? (
          <button type="submit" className="ph-go ph-go--send" aria-label="Send">
            <Icon name="arrowUp" size={22} strokeWidth={2} />
          </button>
        ) : busy ? (
          <button type="button" className="ph-go ph-go--stop" onClick={onStop} aria-label="Stop">
            <Icon name="stop" size={18} strokeWidth={2} />
          </button>
        ) : (
          <span className="ph-go ph-go--orb">
            <Core
              status={status}
              rgb={rgb}
              onClick={onListen}
              label={status === "listening" ? "Send now" : "Talk"}
            />
          </span>
        )}
      </form>
      {more && (
        <>
          {/* Any file: sendUpload sorts it (Android reports .md as octet-stream). */}
          <input ref={fileRef} type="file" onChange={pickPhoto} hidden />
          <Sheet
            open={menu}
            title="More"
            onClose={closeMenu}
            onBack={page ? () => setPage(null) : undefined}
            backLabel="Routines"
            className="mobile-tools-sheet"
          >
            {page === "routines" ? (
              <nav className="mobile-tools-list" aria-label="Run a routine">
                {more.routines.map((r) => (
                  <button
                    key={r.name}
                    type="button"
                    className="mobile-tools-item"
                    disabled={busy}
                    onClick={then(() => more.runRoutine(r.name))}
                  >
                    <Icon name="play" size={20} />
                    <span className="mobile-tools-item__text">
                      <span>{r.name.charAt(0).toUpperCase() + r.name.slice(1)}</span>
                      <small>Run it now</small>
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  className="mobile-tools-item"
                  onClick={then(more.onOpenIdeas)}
                >
                  <Icon name={more.routines.length ? "edit" : "plus"} size={20} />
                  <span className="mobile-tools-item__text">
                    <span>{more.routines.length ? "Edit routines" : "Make a routine"}</span>
                    <small>In Ideas</small>
                  </span>
                  <Icon name="chevronRight" size={15} />
                </button>
              </nav>
            ) : (
              <nav className="mobile-tools-list" aria-label="More for this request">
                <button
                  type="button"
                  className="mobile-tools-item"
                  disabled={busy}
                  onClick={choosePhoto}
                >
                  <Icon name="image" size={20} />
                  <span className="mobile-tools-item__text">
                    <span>Ask about a photo or file</span>
                    <small>
                      {typed ? `With “${text.trim()}”` : "A photo, a PDF, or a text file"}
                    </small>
                  </span>
                  <Icon name="chevronRight" size={15} />
                </button>
                <button
                  type="button"
                  className="mobile-tools-item"
                  role="switch"
                  aria-checked={Boolean(more.searchNext)}
                  onClick={then(() => more.onSearchNext(!more.searchNext))}
                >
                  <Icon name="globe" size={20} />
                  <span className="mobile-tools-item__text">
                    <span>Search the web</span>
                    <small>For your next request, then it turns off</small>
                  </span>
                  <span className="mobile-tools-switch" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="mobile-tools-item"
                  onClick={() => setPage("routines")}
                >
                  <Icon name="play" size={20} />
                  <span className="mobile-tools-item__text">
                    <span>Routines</span>
                    <small>
                      {more.routines.length
                        ? `${more.routines.length} saved, one tap to run`
                        : "None yet"}
                    </small>
                  </span>
                  <Icon name="chevronRight" size={15} />
                </button>
              </nav>
            )}
          </Sheet>
        </>
      )}
    </div>
  );
}
