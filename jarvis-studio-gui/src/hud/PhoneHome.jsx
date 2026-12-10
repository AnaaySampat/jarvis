/* PhoneHome.jsx — the phone's home screen. JARVIS speaks in sentences (a greeting and the
   weather) instead of showing widgets, offers a few things to try, and answers what you
   just asked right here, in large type. The orb is the talk button, in the bar at the
   bottom (Composer), under your thumb. Cyan only ever means JARVIS: the orb, and the glow
   that rises from the bar while it listens. */
import { useEffect, useRef, useState } from "react";
import Icon from "../components/Icon";
import Sheet from "../components/Sheet";
import ResponseRenderer from "../components/ResponseRenderer";
import { stripMarkdownForSpeech } from "../brain/formatting";
import { greeting, runRoutine, weatherLine } from "./homeData";
import { loadIdentity } from "../brain/mobile/identity";
import { resolvedLanguage } from "../brain/mobile/language";
import { phoneCopy } from "../brain/mobile/phoneCopy";
import "../components/mobile-app-bar.css";
import "./phone-home.css";

const plain = (text) =>
  stripMarkdownForSpeech(text || "")
    .replace(/\s+/g, " ")
    .trim();

/** What was asked here since this screen opened (or since Clear), each request with its
 *  answer once there is one. Only the latest used to show, so a follow-up made the photo
 *  it was about vanish (2026-11-30). A chat restored at launch, a new chat or a reset
 *  replaces the whole list (its first message changes); a request only appends to it (its
 *  message and the reply, two at most). So home opens on the greeting, not on yesterday's
 *  answer. Status can't mark the start: an instant command answers without it ever
 *  leaving idle. */
function useThread(messages) {
  const [seen, setSeen] = useState({ first: messages[0], since: messages.length });
  let { since } = seen;
  if (messages[0] !== seen.first) {
    // A first request into an empty chat, not a saved one-exchange chat restored at launch:
    // restored messages arrive finalized (useChatActivity.restore), a new request doesn't.
    const appended = seen.first === undefined && messages.length <= 2 && !messages[0]?.finalized;
    since = appended ? 0 : messages.length;
    setSeen({ first: messages[0], since });
  }
  const clear = () => setSeen({ first: messages[0], since: messages.length });
  const thread = [];
  for (const m of messages.slice(since)) {
    if (m.role === "user") thread.push({ q: m, a: null });
    else if (m.role === "jarvis" && thread.length) thread[thread.length - 1].a = m;
  }
  return { thread, clear };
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
  const { thread, clear } = useThread(messages);
  const { assistantName, addressAs } = loadIdentity();
  const language = resolvedLanguage();
  const copy = phoneCopy(language);
  // An Italian screen should not call the user "sir": the default appellativo becomes
  // "signore" there, while a name the user typed is kept as it is.
  const addressee = language === "it" && addressAs === "sir" ? "signore" : addressAs;
  const busyLine = {
    listening: copy.listening,
    thinking: copy.thinking,
    working: copy.working,
    speaking: copy.speaking,
  };
  const listening = status === "listening";
  const end = useRef(null);
  const latest = thread[thread.length - 1];
  // The newest request (and then its answer) scrolls into view as it arrives.
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [thread.length, latest?.a]);

  if (latest) {
    const answer = latest.a;
    const said = answer ? plain(answer.text) : "";
    const size = said.length <= 80 ? "short" : said.length <= 220 ? "medium" : "long";
    return (
      <section className="ph ph--answer" aria-label="JARVIS">
        {thread.slice(0, -1).map(({ q, a }, i) => (
          <div key={q.id ?? i} className="ph-earlier">
            <p className="ph-q">{plain(q.text)}</p>
            {a && (
              <div className="ph-a ph-a--earlier">
                <ResponseRenderer text={a.text} actions={a.actions} runAction={runAction} />
              </div>
            )}
          </div>
        ))}
        <p className="ph-q">{plain(latest.q.text)}</p>
        {answer && (said || answer.actions?.length) ? (
          <div className={`ph-a ph-a--${size}`} aria-live="polite">
            <ResponseRenderer text={answer.text} actions={answer.actions} runAction={runAction} />
          </div>
        ) : (
          <p className="ph-wait" role="status">
            {(status === "working" && activeGoal) || busyLine[status] || copy.thinking}
          </p>
        )}
        {answer && status === "idle" && (
          <div className="ph-after">
            <button type="button" onClick={onOpenChat}>
              {copy.openChat}
            </button>
            <button type="button" onClick={clear}>
              {copy.clear}
            </button>
          </div>
        )}
        <span ref={end} aria-hidden="true" />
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
    ...copy.starters.map((s) => ({ ...s, run: () => onAsk(s.text) })),
  ].slice(0, 3);

  return (
    <section className={`ph${listening ? " ph--hushed" : ""}`} aria-label={assistantName}>
      <h1 className="ph-hello">
        {greeting(new Date().getHours(), language)}, {addressee}.
        <span className="ph-brief">{weatherLine(weather, language) || copy.brief}</span>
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
      <ul className="ph-try" aria-label={copy.thingsToTry}>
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
  paused,
  status,
  busy,
  wakeOn,
  placeholder,
  onSend,
  onWarm,
  onListen,
  onStop,
  more,
}) {
  const { assistantName } = loadIdentity();
  const copy = phoneCopy(resolvedLanguage());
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
      ? copy.listening
      : busy && status === "idle"
        ? copy.working
        : more?.searchNext
          ? copy.searchWebFor
          : placeholder || (wakeOn ? copy.wakeHint : copy.askName(assistantName));
  return (
    <div className={`ph-bar ph-bar--${busy && status === "idle" ? "working" : status}`}>
      <span className="ph-glow" aria-hidden="true" />
      <form className="ph-field" onSubmit={submit}>
        {more && (
          <button
            type="button"
            className="ph-more"
            aria-label={copy.moreTitle}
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
            aria-label={copy.webChipAria}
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
          onFocus={onWarm}
          placeholder={hint}
          aria-label={copy.askName(assistantName)}
          enterKeyHint="send"
        />
        {typed ? (
          <button type="submit" className="ph-go ph-go--send" aria-label={copy.send}>
            <Icon name="arrowUp" size={22} strokeWidth={2} />
          </button>
        ) : busy ? (
          <button
            type="button"
            className="ph-go ph-go--stop"
            onClick={onStop}
            aria-label={copy.stop}
          >
            <Icon name="stop" size={18} strokeWidth={2} />
          </button>
        ) : (
          <span className="ph-go ph-go--orb">
            <Core
              status={status}
              rgb={rgb}
              paused={paused}
              onClick={onListen}
              label={status === "listening" ? copy.sendNow : copy.talk}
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
            title={copy.moreTitle}
            onClose={closeMenu}
            onBack={page ? () => setPage(null) : undefined}
            backLabel={copy.backLabel}
            className="mobile-tools-sheet"
          >
            {page === "routines" ? (
              <nav className="mobile-tools-list" aria-label={copy.runRoutineAria}>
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
                      <small>{copy.runNow}</small>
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
                    <span>{more.routines.length ? copy.editRoutines : copy.makeRoutine}</span>
                    <small>{copy.inIdeas}</small>
                  </span>
                  <Icon name="chevronRight" size={15} />
                </button>
              </nav>
            ) : (
              <nav className="mobile-tools-list" aria-label={copy.moreForRequestAria}>
                <button
                  type="button"
                  className="mobile-tools-item"
                  disabled={busy}
                  onClick={choosePhoto}
                >
                  <Icon name="image" size={20} />
                  <span className="mobile-tools-item__text">
                    <span>{copy.photoTitle}</span>
                    <small>{typed ? copy.withText(text.trim()) : copy.photoSub}</small>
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
                    <span>{copy.searchWeb}</span>
                    <small>{copy.searchWebSub}</small>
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
                    <span>{copy.routines}</span>
                    <small>
                      {more.routines.length
                        ? copy.savedRoutines(more.routines.length)
                        : copy.noneYet}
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
