/* TalkBar.jsx — the conversation page's bar, where every page's bar is: type, attach, talk, and
   Stop while JARVIS works. What can't be sent yet stays in the box. */
import { useEffect, useRef, useState } from "react";
import Icon from "../../components/Icon";
import { agentById } from "../../brain/agents";

/** The box grows with what is typed, up to a few lines. */
const TALLEST = 132;

export default function TalkBar({ chat }) {
  const { status, messages = [], onSend, onWarm, onStop, onUpload, onListen } = chat;
  const [draft, setDraft] = useState("");
  const box = useRef(null);
  const file = useRef(null);
  const listening = status === "listening";
  // While it works nothing new is taken; while it only reads its answer out, a typed message
  // goes (sending stops the reading: useChatTurns).
  const working =
    status === "thinking" || status === "working" || messages.some((m) => m.streaming);
  const busy = working || status === "speaking";
  const typed = Boolean(draft.trim());

  useEffect(() => {
    const el = box.current;
    if (!el?.style) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, TALLEST)}px`;
  }, [draft]);

  const send = () => {
    const text = draft.trim();
    if (!text || working) return;
    setDraft("");
    // Not sent after all (the reading wouldn't stop in time): the words come back.
    void Promise.resolve(onSend(text)).then((sent) => {
      if (sent === false) setDraft((now) => now || text);
    });
  };
  const attach = (e) => {
    const picked = e.target.files?.[0];
    if (picked) {
      onUpload(picked, draft.trim());
      setDraft("");
    }
    e.target.value = ""; // the same one can be picked again
  };

  return (
    <form
      className="sp-bar ch-bar"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {onUpload && (
        <>
          {/* Any file: sendUpload sorts it (Android reports .md and .csv as octet-stream). */}
          <input ref={file} type="file" onChange={attach} hidden />
          <button
            type="button"
            className="ch-bar__tool"
            aria-label="Attach a photo or file"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            <Icon name="plus" size={22} strokeWidth={1.8} />
          </button>
        </>
      )}
      <textarea
        ref={box}
        rows={1}
        value={draft}
        aria-label="Message JARVIS"
        placeholder={
          listening
            ? "Listening…"
            : chat.agentMode && chat.activeAgent !== "auto"
              ? `Ask ${agentById(chat.activeAgent).name}`
              : "Ask me anything"
        }
        enterKeyHint="send"
        onFocus={onWarm}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          // Enter sends; Shift+Enter, or a word still being composed, keeps typing.
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent?.isComposing) return;
          e.preventDefault();
          send();
        }}
      />
      {busy && onStop && (working || !typed) ? (
        <button type="button" className="ch-bar__stop" onClick={onStop}>
          Stop
        </button>
      ) : listening || !typed ? (
        // The same button sends what was said.
        <button
          type="button"
          className={`sp-bar__talk${listening ? " is-listening" : ""}`}
          aria-label={listening ? "Stop and send" : "Talk"}
          onClick={onListen}
        />
      ) : (
        <button type="submit" className="ch-bar__send" aria-label="Send">
          <Icon name="arrowUp" size={22} strokeWidth={2} />
        </button>
      )}
    </form>
  );
}
