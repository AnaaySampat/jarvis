// AssistSheet.jsx — JARVIS as a sheet over the app the user was in, opened by the phone's
// assistant gesture (AssistInbox.kt makes the window see-through). App hides the full UI
// while it shows (html.assist-compact); approval and question prompts still show over it,
// so a request that needs a tap is never stranded behind the sheet.
import { useEffect, useState } from "react";
import Icon from "./Icon";
import { stripMarkdownForSpeech } from "../brain/formatting";
import { useAndroidBack } from "../hooks/useAndroidBack";
import "./assist-sheet.css";

const TITLE = {
  listening: "Listening…",
  thinking: "Thinking…",
  working: "Working on it…",
  speaking: "Speaking",
};
/** How long an answer stays up once JARVIS has finished saying it. */
export const CLOSE_AFTER_MS = 5000;
/** How long it waits, idle, when nothing has been asked. */
export const IDLE_CLOSE_MS = 8000;

const plain = (text) =>
  stripMarkdownForSpeech(text || "")
    .replace(/\s+/g, " ")
    .trim();
const latest = (items, role) => [...items].reverse().find((m) => m.role === role);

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
  const [start, setStart] = useState({
    messages: messages.length,
    warnings: warnings.length,
    sent: false,
  });
  if (!start.sent && (status === "thinking" || status === "working")) {
    setStart({ ...start, sent: true });
  } else if (!start.sent && start.messages !== messages.length) {
    setStart({ ...start, messages: messages.length });
  }
  const [touched, setTouched] = useState(false);
  const fresh = messages.slice(start.messages);
  const ask = latest(fresh, "user");
  const reply = latest(fresh, "jarvis");
  const warning = warnings.length > start.warnings ? warnings[warnings.length - 1] : null;
  const answered = Boolean(reply && !reply.streaming);
  const busy = status === "thinking" || status === "working" || status === "speaking";

  useAndroidBack(true, () => onClose(false));
  useEffect(() => {
    if (touched || prompt || warning || status !== "idle") return undefined;
    // Nothing asked (a wake that wasn't one, or silence): go too, a little later.
    const wait = answered ? CLOSE_AFTER_MS : start.sent ? null : IDLE_CLOSE_MS;
    if (wait === null) return undefined;
    const timer = setTimeout(() => onClose(false), wait);
    return () => clearTimeout(timer);
  }, [answered, touched, prompt, warning, status, start.sent, onClose]);

  const replyText = reply ? plain(reply.text) || (reply.streaming ? "…" : "Done.") : "";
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
        {title && (
          <div className="as-title" role="status">
            <span className="as-bars" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            {title}
          </div>
        )}
        {ask && <p className="as-ask">{plain(ask.text)}</p>}
        {replyText && <p className="as-reply">{replyText}</p>}
        {warning && <p className="as-warn">{warning.text}</p>}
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
          <button
            type="button"
            className="as-close"
            aria-label="Close"
            onClick={() => onClose(false)}
          >
            <Icon name="close" size={20} />
          </button>
        </div>
      </section>
    </div>
  );
}
