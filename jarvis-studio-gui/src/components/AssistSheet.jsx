// AssistSheet.jsx — JARVIS as a sheet over the app the user was in, opened by the phone's
// assistant gesture (AssistInbox.kt makes the window see-through). App hides the full UI
// while it shows (html.assist-compact); approval and question prompts still show over it,
// so a request that needs a tap is never stranded behind the sheet.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Icon from "./Icon";
import RouteChip from "./RouteChip";
import { onScreenChange, screenState, setScreenOn } from "../brain/assistScreen";
import { onlyVisual, stripMarkdownForSpeech } from "../brain/formatting";
import { voiceLevel } from "../brain/platform/voiceLevel";
import { useAndroidBack } from "../hooks/useAndroidBack";
import "./assist-sheet.css";

const TITLE = {
  listening: "Listening…",
  thinking: "Thinking…",
  working: "Working on it…",
  speaking: "Speaking",
};
/** How long an answer stays up once JARVIS has finished saying it: at least this… */
export const CLOSE_AFTER_MS = 5000;
/** …and longer for a longer answer (about a reading pace), up to this. */
export const CLOSE_AFTER_MAX_MS = 15000;
const closeAfterMs = (text = "") =>
  Math.min(CLOSE_AFTER_MAX_MS, Math.max(CLOSE_AFTER_MS, 1500 + text.length * 50));
/** How long it waits, idle, when nothing has been asked. */
export const IDLE_CLOSE_MS = 8000;

const plain = (text) =>
  stripMarkdownForSpeech(text || "")
    .replace(/\s+/g, " ")
    .trim();
const latest = (items, role) => [...items].reverse().find((m) => m.role === role);
/** The answer in words. The sheet draws no chart, table or code: those are in the app. */
const replyLine = (reply) =>
  plain(reply.text) ||
  (reply.streaming ? "…" : onlyVisual(reply.text) ? "Open JARVIS to see it." : "Done.");
/** The newest warning that wasn't already up when the sheet opened. */
const latestNew = (warnings, seen) => [...warnings].reverse().find((w) => !seen.has(w.id)) ?? null;

// screenState() returns a new object each call: compare by value for the store.
let lastScreen = null;
function screenSnapshot() {
  const next = screenState();
  if (next?.label !== lastScreen?.label || next?.on !== lastScreen?.on) lastScreen = next;
  return lastScreen;
}

/** Five bars as high as the user's voice is loud: the sheet's orb. Drawn outside React. */
function VoiceBars({ live }) {
  const box = useRef(null);
  useEffect(() => {
    if (!live || typeof requestAnimationFrame === "undefined") return undefined;
    let shown = 0;
    let raf = 0;
    const draw = () => {
      const heard = voiceLevel() ?? 0.2;
      shown += (heard - shown) * (heard > shown ? 0.5 : 0.12);
      box.current?.style.setProperty("--loud", shown.toFixed(3));
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [live]);
  return (
    <span ref={box} className="as-bars" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

/**
 * `onClose(full)`: full opens the whole app, otherwise JARVIS steps back to the app it
 * covered. It steps back by itself CLOSE_AFTER_MS after an answer, or IDLE_CLOSE_MS when
 * nothing was asked, unless the user has touched it or a prompt or warning is showing.
 */
export default function AssistSheet({
  status,
  messages = [],
  warnings = [],
  prompt,
  onListen,
  onStop,
  onClose,
}) {
  // Only this request: until it goes out, whatever lands in the chat is older (a cold
  // start restores the conversation and may add the greeting after the sheet is up).
  // Warnings by id, not count: toasts expire and a repeat replaces its twin (useWarnings).
  const [start, setStart] = useState(() => ({
    messages: messages.length,
    warnings: new Set(warnings.map((w) => w.id)),
    sent: false,
  }));
  if (!start.sent && (status === "thinking" || status === "working")) {
    setStart({ ...start, sent: true });
  } else if (!start.sent && start.messages !== messages.length) {
    setStart({ ...start, messages: messages.length });
  }
  const [touched, setTouched] = useState(false);
  // "This": the app under the sheet, read before it drew (assistScreen.ts). While the chip
  // is on, each request from here carries its words; a tap turns that off.
  const screen = useSyncExternalStore(onScreenChange, screenSnapshot);
  const fresh = messages.slice(start.messages);
  const ask = latest(fresh, "user");
  const reply = latest(fresh, "jarvis");
  const warning = latestNew(warnings, start.warnings);
  const answered = Boolean(reply && !reply.streaming);
  const busy = status === "thinking" || status === "working" || status === "speaking";

  const replyText = reply ? replyLine(reply) : "";
  useAndroidBack(true, () => onClose(false));
  useEffect(() => {
    if (touched || prompt || warning || status !== "idle") return undefined;
    // Nothing asked (a wake that wasn't one, or silence — "Didn't catch that", useVoice):
    // go too, a little later. Only a request still waiting for its answer holds it.
    const wait = answered ? closeAfterMs(replyText) : ask ? null : IDLE_CLOSE_MS;
    if (wait === null) return undefined;
    const timer = setTimeout(() => onClose(false), wait);
    return () => clearTimeout(timer);
  }, [answered, ask, replyText, touched, prompt, warning, status, onClose]);

  const title = TITLE[status] || (reply ? "" : "Ask me anything");
  return (
    <div className="as-root">
      <button
        type="button"
        className="as-backdrop"
        aria-label="Close JARVIS"
        onClick={() => onClose(false)}
      />
      <section
        className={`as-card as-card--${status}`}
        role="dialog"
        aria-label="JARVIS"
        onPointerDown={() => setTouched(true)}
      >
        <button
          type="button"
          className="as-close"
          aria-label="Close"
          onClick={() => onClose(false)}
        >
          <Icon name="close" size={20} />
        </button>
        {ask && (
          <p className="as-ask">
            <span className="pg-q">{plain(ask.text)}</span>
          </p>
        )}
        {title && (
          <div className="as-title" role="status">
            <VoiceBars live={status === "listening"} />
            {title}
          </div>
        )}
        <RouteChip />
        {replyText && (
          <p className={`as-reply ${replyText.length > 90 ? "is-long" : ""}`}>{replyText}</p>
        )}
        {warning && <p className="as-warn">{warning.text}</p>}
        {screen && (
          <button
            type="button"
            className={`as-screen${screen.on ? " is-on" : ""}`}
            aria-pressed={screen.on}
            onClick={() => setScreenOn(!screen.on)}
            title={
              screen.on
                ? "JARVIS reads what's on screen with your request. Tap to stop."
                : "Tap to let JARVIS read what's on screen with your request."
            }
          >
            <Icon name={screen.on ? "eye" : "eyeOff"} size={14} />
            {screen.on ? `Reading: ${screen.label}` : `Not reading ${screen.label}`}
          </button>
        )}
        <div className="as-actions">
          <button type="button" className="as-open" onClick={() => onClose(true)}>
            Open JARVIS
          </button>
          <button
            type="button"
            className={`as-mic${status === "listening" ? " is-live" : ""}`}
            onClick={busy ? onStop : onListen}
            aria-label={status === "listening" ? "Send now" : busy ? "Stop" : "Talk"}
          >
            <Icon name={busy ? "stop" : status === "listening" ? "send" : "mic"} size={24} />
          </button>
        </div>
      </section>
    </div>
  );
}
