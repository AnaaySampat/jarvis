/* PhoneHome.jsx — the phone's home. One orb, one bar, and what JARVIS has to say: a greeting
   and what comes next when nothing is going on, the conversation once there is one. Which of
   these shows is homeView.js's answer; the orb itself is drawn by HomeStage, which goes
   wherever a data-orb box is in here or in the bar (Composer, below). */
import { useEffect, useRef, useState } from "react";
import Icon from "../components/Icon";
import Sheet from "../components/Sheet";
import ResponseRenderer from "../components/ResponseRenderer";
import ChatToolActivity from "../components/ChatToolActivity";
import { LIVE_TOOL_STATES } from "../hooks/chatToolActivity";
import RouteChip from "../components/RouteChip";
import { Note } from "../components/page";
import { stripMarkdownForSpeech } from "../brain/formatting";
import { useAndroidBack } from "../hooks/useAndroidBack";
import { answered } from "./homeView";
import { runRoutine } from "./homeData";
import "../components/mobile-app-bar.css";
import "./phone-home.css";

const plain = (text) =>
  stripMarkdownForSpeech(text || "")
    .replace(/\s+/g, " ")
    .trim();
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Ones that run at once with no AI model, no key and no app control (directCommands.ts),
// so a first tap works on a fresh install.
const STARTERS = ["Turn on the flashlight", "Set a timer for 5 minutes", "Open YouTube"];

const BUSY_LINE = {
  listening: "Listening…",
  thinking: "Thinking…",
  working: "Working on it…",
  speaking: "Speaking…",
};

/** Steps shown while a task runs: enough to see it move, never a wall of forty. */
const STEPS_SHOWN = 4;

/** A step as homeFeed says it, with what was tapped drawn as a key and what was typed
 *  underlined, instead of both in quote marks. */
function StepWords({ text }) {
  const [, verb, what] = /^(Tap|Hold|Double-tap|Select|Type) “(.+)”$/s.exec(text) || [];
  if (!verb) return text;
  return (
    <>
      {verb} <b className={verb === "Type" ? "ph-typed" : "ph-key"}>{what}</b>
    </>
  );
}

/** What the sign before a step says, for TalkBack. */
const STEP_STATE = { done: "Done", failed: "Didn’t work", now: "Now", todo: "To do" };

/** The task's steps on a thread; when there are many, the ones around where it is. */
function Steps({ task }) {
  const all = task.steps;
  const at = all.reduce((last, s, i) => (s.state === "todo" ? last : i), -1);
  const from = Math.max(0, Math.min(all.length - STEPS_SHOWN, at - STEPS_SHOWN + 2));
  const steps = all.slice(from, from + STEPS_SHOWN);
  const after = all.length - from - steps.length;
  if (!steps.length) return null;
  return (
    <ol className="ph-steps" aria-label="Steps">
      {from > 0 && <li className="ph-steps-more">{`${from} before this`}</li>}
      {steps.map((s, i) => (
        <li
          key={from + i}
          className={`is-${s.state}`}
          aria-current={s.state === "now" ? "step" : undefined}
        >
          <i aria-hidden="true">
            {s.state === "done" ? (
              <Icon name="check" size={18} />
            ) : s.state === "failed" ? (
              <Icon name="close" size={18} />
            ) : s.state === "todo" ? (
              from + i + 1
            ) : null}
          </i>
          <span>
            <span className="ph-sr">{STEP_STATE[s.state]}: </span>
            <StepWords text={s.text} />
          </span>
        </li>
      ))}
      {after > 0 && <li className="ph-steps-more">{`${after} after this`}</li>}
    </ol>
  );
}

/** What is being done, where the request above it doesn't already say so. */
function taskLine(task, asked) {
  if (!task) return "";
  const same = task.goal?.toLowerCase() === plain(asked).toLowerCase();
  return same ? task.app && `Working in ${task.app}…` : task.goal;
}

/** How long something still waits (a share of its time), or only that it does. */
function Left({ share }) {
  return share == null ? (
    <span className="ph-dot" aria-hidden="true" />
  ) : (
    <span className="ph-left" style={{ "--p": `${Math.round(share * 100)}%` }} aria-hidden="true" />
  );
}

function Card({ title, detail, left, onClick }) {
  return (
    <button type="button" className="ph-card" onClick={onClick}>
      <Left share={left} />
      <span className="ph-card-text">
        <span>{title}</span>
        {detail && <small>{detail}</small>}
      </span>
    </button>
  );
}

/** What needs the user, as one card over the bar. More than one: a list behind it. */
function Needs({ needs, onCheckSetup }) {
  const [open, setOpen] = useState(false);
  // What JARVIS noticed is only said once its words are on screen: here when it is the only
  // one, or in the list.
  const shown = open || needs.length === 1 ? needs : [];
  const toSee = shown.filter((n) => n.seen).map((n) => n.id);
  const latest = useRef(shown);
  useEffect(() => {
    latest.current = shown;
  });
  const ids = toSee.join();
  useEffect(() => {
    if (ids) for (const n of latest.current) n.seen?.();
  }, [ids]);
  if (!needs.length) return null;
  const [first] = needs;
  const others = needs.length - 1;
  const setup = needs.some((n) => n.kind === "setup");
  return (
    <>
      <Card
        title={first.title}
        detail={
          others
            ? `And ${others === 1 ? "one other thing needs" : `${others} other things need`} you`
            : first.detail
        }
        left={first.left}
        onClick={others ? () => setOpen(true) : first.open}
      />
      {setup && !others && onCheckSetup && (
        <button type="button" className="ph-link" onClick={onCheckSetup}>
          Check everything else too
        </button>
      )}
      <Sheet
        open={open && others > 0}
        title="Needs you"
        onClose={() => setOpen(false)}
        low
        className="ph-needs"
      >
        {needs.map((n) => (
          <Card
            key={n.id}
            title={n.title}
            detail={n.detail}
            left={n.left}
            onClick={() => {
              setOpen(false);
              n.open?.();
            }}
          />
        ))}
        {setup && onCheckSetup && (
          <button
            type="button"
            className="ph-link"
            onClick={() => {
              setOpen(false);
              onCheckSetup();
            }}
          >
            Check everything else too
          </button>
        )}
      </Sheet>
    </>
  );
}

/** Copies the answer's words; says so where it was tapped. */
function CopyAnswer({ text }) {
  const [copied, setCopied] = useState(null);
  const copy = async () => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    setCopied(ok ? "Copied" : "Couldn't copy it");
  };
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" className="ph-copy" onClick={copy} aria-label="Copy the answer">
      <Icon name={copied === "Copied" ? "check" : "copy"} size={20} />
      <span role="status">{copied}</span>
    </button>
  );
}

/** The ask bar and the things to say above it: focus moving between them keeps both. */
const inTyping = (el) => Boolean(el?.closest?.(".ph-say, .ph-field"));

/** Where the orb stands: HomeStage draws it on this box, and the box is what you tap. The
 *  Iron Man reactor (`own`) is its own drawing and button, so it goes inside. No `tap`: the
 *  orb isn't here (no room) or a tap would do nothing. */
function OrbPlace({ mood, ring = false, own, onTap, tap = true }) {
  if (own) return <div className={`ph-orb ph-orb--${mood} ph-orb--own`}>{own}</div>;
  return (
    <div className={`ph-orb ph-orb--${mood}${ring ? " has-ring" : ""}`} data-orb={mood}>
      {tap && mood !== "working" && (
        <button
          type="button"
          className="ph-orb-tap"
          onClick={onTap}
          aria-label={mood === "listening" ? "Send now" : "Talk to JARVIS"}
        />
      )}
    </div>
  );
}

/** After "Hey Jarvis" the phone itself hears when you stop (`bySelf`); a tap can't end it. */
const doneHint = (bySelf) => (bySelf ? "I’ll go when you stop talking" : "Tap me when you’re done");

/** The orb over a conversation, while JARVIS listens or hasn't answered: it stands on the
 *  bar, in a space of its own, so the words above stay readable. */
export function Rise({ listening, bySelf, own, onListen }) {
  return (
    <div className="ph-rise">
      <OrbPlace
        mood={listening ? "listening" : "working"}
        own={own}
        onTap={onListen}
        tap={!bySelf}
      />
      {listening && <p className="ph-hint">{doneHint(bySelf)}</p>}
    </div>
  );
}

export default function PhoneHome({
  status,
  view,
  thread = [],
  feed,
  ring = false,
  bigCore = null,
  onCheckSetup,
  routines = [],
  onAsk,
  onSend,
  runAction,
  onOpenChat,
  onShowChat,
  agentRow,
  onOpenTasks,
  onStopTask,
  onOpenHistory,
  onOpenIdeas,
  onCloseTyping,
  onListen,
  hasHistory = false,
  apart = false, // the running task isn't this chat's: it came from the PC, a routine…
  bySelf = false,
  fits = true, // HomeStage: the orb has room where the page wants it
}) {
  const end = useRef(null);
  const start = useRef(null);
  const latest = thread[thread.length - 1];
  const chat = view.name === "chat";
  const { task, needs = [], lines = [], events = [] } = feed;
  const waitingRows = needs.filter((n) => n.kind === "waiting");
  // The newest request (and then its answer) scrolls into view as it arrives. An answer
  // longer than the screen starts at its beginning.
  useEffect(() => {
    if (!chat || !end.current?.scrollIntoView) return;
    const room = end.current.closest(".home-main")?.clientHeight ?? 0;
    const tall =
      answered(latest?.a) &&
      end.current.getBoundingClientRect().bottom - start.current.getBoundingClientRect().top > room;
    if (tall) start.current.scrollIntoView({ block: "start", behavior: "smooth" });
    else end.current.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [chat, view.rise, thread.length, latest?.a]);
  useAndroidBack(view.name === "typing", onCloseTyping);

  const orb = (mood) => (
    <OrbPlace
      mood={mood}
      ring={ring}
      own={bigCore}
      onTap={onListen}
      tap={fits && !(bySelf && mood === "listening")}
    />
  );
  // It can run out while something else is on screen, so it shows in every view.
  const waits = waitingRows.length > 0 && (
    <div className="ph-low">
      <Needs needs={waitingRows} />
    </div>
  );

  if (chat) {
    // The tools a reply used (running, done or failed), the same list the chat shows, so
    // what JARVIS is doing is on the home screen too, not only behind Open chat (2026-12-14).
    // The running phone or PC task isn't in it while its steps show: they say more.
    const stepped = status !== "idle" && task?.steps.length > 0;
    const tools = (m) => (
      <>
        <ChatToolActivity
          rows={
            stepped && m === latest.a
              ? m.toolActivity?.filter(
                  (r) => !(r.state === "running" && /^(phone|pc)_task$/.test(r.tool)),
                )
              : m.toolActivity
          }
          finished={m.finalized === true}
          onOpenTasks={onOpenTasks}
          onStopTask={onStopTask}
        />
        {m.activityUnavailable && (
          <p className="chat-tools-overview">Saved tool activity is no longer available.</p>
        )}
      </>
    );
    const answer = latest.a;
    const said = answer ? plain(answer.text) : "";
    // Not `said`: an answer that is only a table or code has no words and still shows.
    const shown = Boolean(answer?.text?.trim());
    const size = said.length <= 70 ? "short" : "long";
    const over = answered(answer);
    const separate = apart && over && task;
    return (
      <section className="ph ph--answer" aria-label="JARVIS">
        {thread.slice(0, -1).map(({ q, a }, i) => (
          <div key={q.id ?? i} className="ph-earlier">
            <p className="ph-q">{plain(q.text)}</p>
            {q.note && <Note>{q.note}</Note>}
            {a && (
              <div className="ph-a ph-a--earlier">
                {tools(a)}
                <ResponseRenderer text={a.text} actions={a.actions} runAction={runAction} />
              </div>
            )}
          </div>
        ))}
        <p className="ph-q" ref={start}>
          {plain(latest.q.text)}
        </p>
        {latest.q.note && <Note>{latest.q.note}</Note>}
        {answer && (shown || answer.actions?.length || answer.toolActivity?.length) ? (
          <div className={`ph-a ph-a--${size}`} aria-live="polite">
            {tools(answer)}
            <ResponseRenderer text={answer.text} actions={answer.actions} runAction={runAction} />
          </div>
        ) : null}
        {/* Until the reply's words come: under its tools while they run. A reply that
            ended with tools only (all failed, say) has no words to wait for. */}
        {!over && (
          <p className="ph-wait" role="status">
            {(status === "working" && taskLine(task, latest.q.text)) ||
              // A tool row running above: it is working, not thinking (device run 2026-12-17).
              (status === "thinking" &&
                answer?.toolActivity?.some((row) => LIVE_TOOL_STATES.has(row.state)) &&
                BUSY_LINE.working) ||
              BUSY_LINE[status] ||
              "Thinking…"}
          </p>
        )}
        {task && status !== "idle" && !separate && <Steps task={task} />}
        {answer && (status === "idle" || separate) && (
          <div className="ph-after">
            {said && <CopyAnswer key={latest.q.id} text={answer.text} />}
            <button type="button" onClick={onOpenChat}>
              Open chat
            </button>
            {onOpenHistory && (
              <button type="button" onClick={onOpenHistory}>
                Recent chats
              </button>
            )}
          </div>
        )}
        {separate && (
          <div className="ph-apart">
            <p role="status">{task.goal || BUSY_LINE.working}</p>
            <Steps task={task} />
          </div>
        )}
        <span ref={end} aria-hidden="true" />
        {waitingRows.length > 0 && (
          <div className="ph-low ph-low--chat">
            <Needs needs={waitingRows} />
          </div>
        )}
      </section>
    );
  }

  if (view.name === "listening")
    return (
      <section className="ph ph--middle" aria-label="JARVIS">
        {orb("listening")}
        <div className="ph-hello" role="status">
          <h1 className="ph-heard">I’m listening</h1>
          <p className="ph-hint">{doneHint(bySelf)}</p>
        </div>
        {waits}
      </section>
    );

  if (view.name === "working")
    return (
      <section className="ph ph--task" aria-label="JARVIS">
        <p className="ph-wait" role="status">
          {task?.goal || BUSY_LINE[status] || BUSY_LINE.working}
        </p>
        {task && <Steps task={task} />}
        {orb("working")}
        {waits}
      </section>
    );

  if (view.name === "typing") {
    const sayings = [
      ...routines.slice(0, 2).map((r) => ({
        text: capital(r.name),
        run: () => runRoutine(runAction, onSend, r.name),
      })),
      ...STARTERS.map((text) => ({ text, run: () => onAsk(text) })),
    ].slice(0, waits ? 2 : 3);
    return (
      <section className="ph ph--middle ph--typing" aria-label="JARVIS">
        {orb("typing")}
        {/* A tap here must not close the keyboard first: that would take the list away
            before the tap lands. */}
        <div
          className="ph-say"
          onBlur={(e) => {
            if (!inTyping(e.relatedTarget)) onCloseTyping();
          }}
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
        >
          <ul aria-label="Things to say">
            {sayings.map((t) => (
              <li key={t.text}>
                <button
                  type="button"
                  onClick={() => {
                    onCloseTyping();
                    t.run();
                  }}
                >
                  <span className="ph-quote">{t.text}</span>
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="ph-link"
            onClick={() => {
              onCloseTyping();
              onOpenIdeas();
            }}
          >
            More things to say
          </button>
        </div>
        {waits}
      </section>
    );
  }

  return (
    <section className="ph ph--middle" aria-label="JARVIS">
      {orb("hello")}
      <div className="ph-hello">
        <h1>
          {lines.map((line) => (
            <span key={line}>{line.replace(/'/g, "’")} </span>
          ))}
        </h1>
        {/* The ring round the orb, for TalkBack. */}
        {events.length > 0 && (
          <ul className="ph-sr" aria-label="In the next twelve hours">
            {events.map((e) => (
              <li key={`${e.at} ${e.label}`}>{`${e.time}: ${e.label}`}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="ph-low">
        {agentRow}
        <Needs needs={needs} onCheckSetup={onCheckSetup} />
        {latest ? (
          <button type="button" className="ph-link ph-back" onClick={onShowChat}>
            <span>Back to </span>
            <span className="ph-quote">{plain(latest.q.text)}</span>
          </button>
        ) : (
          hasHistory &&
          onOpenHistory && (
            <button type="button" className="ph-link" onClick={onOpenHistory}>
              Recent chats
            </button>
          )
        )}
      </div>
    </section>
  );
}

/* The one bar to type or talk. Its right end is the talk button: the orb itself when it
   isn't standing somewhere bigger (`orbHere`; HomeStage draws it on the data-orb box), a
   microphone when it is. It becomes Send once something is typed, and Stop is beside it
   while JARVIS is busy, also with something typed. `Core` is the Iron Man reactor, which
   draws itself, here only when it isn't in the middle of the page. The + holds what
   goes with a request (a photo, a web search) and the routines, one tap to run. `pet` is
   Blip (src/pet/HomePet.jsx), sitting on the bar's edge when it's switched on. */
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
  onCancelListen,
  onStop,
  more,
  pet = null,
  orbHere = true,
  bySelf = false,
  onTyping,
  prefill, // {text, n}: words chosen on a page, put here to send or change; n makes repeats count
}) {
  const [text, setText] = useState("");
  const [filled, setFilled] = useState(prefill?.n ?? 0);
  if (prefill && prefill.n !== filled) {
    setFilled(prefill.n);
    setText(prefill.text);
  }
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
    const t = text.trim();
    setText("");
    onTyping?.(false);
    // Sent: the keyboard goes, so the answer and the bar aren't left behind it (Samsung
    // kept it open after Enter, device run 2026-12-17).
    if (e.currentTarget?.querySelector) e.currentTarget.querySelector("input:focus")?.blur();
    // While a reply is read out it stops and this goes; while JARVIS is still working on
    // the last request it isn't sent (a warning says so), and the words come back here.
    void Promise.resolve(onSend(t)).then((sent) => {
      if (sent === false) setText((now) => now || t);
    });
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
  // Talking, stopping or cancelling ends the typing; what was typed stays in the box.
  const instead = (run) => () => {
    onTyping?.(false);
    run?.();
  };
  // While JARVIS is busy the bar says so: it can't take the next request yet.
  const hint =
    status === "listening"
      ? BUSY_LINE.listening
      : busy
        ? BUSY_LINE[status] || BUSY_LINE.working
        : more?.searchNext
          ? "Search for…"
          : placeholder || (wakeOn ? "Ask, or say “Hey Jarvis”" : "Ask JARVIS");
  return (
    <div className={`ph-bar ph-bar--${busy && status === "idle" ? "working" : status}`}>
      <span className="ph-glow" aria-hidden="true" />
      <form
        className="ph-field"
        onSubmit={submit}
        onBlur={(e) => {
          if (!inTyping(e.relatedTarget)) onTyping?.(false);
        }}
      >
        {/* Blip, perched on the bar's top edge (src/pet/). */}
        {pet}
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
            onClick={() => {
              onTyping?.(false); // the chip goes, and the focus with it
              more.onSearchNext(false);
            }}
          >
            <Icon name="globe" size={15} />
            Web
            <Icon name="close" size={13} />
          </button>
        )}
        {/* Where JARVIS's voice goes, while hands-free with earbuds is on. */}
        {!typed && <RouteChip />}
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => {
            onWarm?.();
            onTyping?.(true);
          }}
          placeholder={hint}
          aria-label="Ask JARVIS"
          enterKeyHint="send"
        />
        {busy && (
          <button
            type="button"
            className="ph-go ph-go--stop"
            onClick={instead(onStop)}
            aria-label="Stop"
          >
            Stop
          </button>
        )}
        {status === "listening" && onCancelListen && (
          <button type="button" className="ph-cancel" onClick={instead(onCancelListen)}>
            Cancel
          </button>
        )}
        {typed ? (
          <button type="submit" className="ph-go ph-go--send" aria-label="Send">
            <Icon name="arrowUp" size={22} strokeWidth={2} />
          </button>
        ) : busy || bySelf ? (
          // Nothing to tap, but the orb may be here: JARVIS has answered and is speaking.
          orbHere && !Core && <span className="ph-dock" data-orb="dock" aria-hidden="true" />
        ) : Core && orbHere ? (
          <span className="ph-go ph-go--orb">
            <Core
              status={status}
              rgb={rgb}
              paused={paused}
              onClick={instead(onListen)}
              label={status === "listening" ? "Send now" : "Talk"}
            />
          </span>
        ) : (
          <button
            type="button"
            className="ph-go ph-go--talk"
            data-orb={orbHere ? "dock" : undefined}
            onClick={instead(onListen)}
            aria-label={status === "listening" ? "Send now" : "Talk"}
          >
            {!orbHere && (
              <Icon name={status === "listening" ? "arrowUp" : "mic"} size={22} strokeWidth={1.8} />
            )}
          </button>
        )}
      </form>
      {more && (
        <>
          {/* Any file: sendUpload sorts it (Android reports .md as octet-stream). */}
          <input ref={fileRef} type="file" onChange={pickPhoto} hidden />
          <Sheet
            open={menu}
            title={page ? "Routines" : "Add to your request"}
            onClose={closeMenu}
            onBack={page ? () => setPage(null) : undefined}
            low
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
                  onClick={then(more.onOpenRoutines)}
                >
                  <Icon name={more.routines.length ? "edit" : "plus"} size={20} />
                  <span className="mobile-tools-item__text">
                    <span>{more.routines.length ? "Edit routines" : "Make a routine"}</span>
                    <small>In Automations</small>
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
