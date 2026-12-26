/* Conversation.jsx — one chat, whole: what the user said in quotes, what JARVIS answered as
   text, and everything that came with it (what it ran, cards, tables, pictures, the agents
   talking). The page's own bar is where the next thing is typed or said. */
import { memo, useEffect, useRef, useState } from "react";
import ChatToolActivity from "../components/ChatToolActivity";
import Icon from "../components/Icon";
import { Note, Row, Switch, Voice } from "../components/page";
import ResponseRenderer from "../components/ResponseRenderer";
import Sheet, { HeaderButton } from "../components/Sheet";
import { agentById } from "../brain/agents";
import { AgentRow } from "../hud/HudPanels";
import { LIVE_TOOL_STATES } from "../hooks/chatToolActivity";
import TalkBar from "./chats/TalkBar";
import "../hud/phone-home.css";
import "./chats/chats.css";

// One tap sends it. The first three run at once with no AI model (directCommands.ts).
const STARTERS = [
  "Turn on the flashlight",
  "Set a timer for 5 minutes",
  "Open YouTube",
  "What can you do?",
];
const AGENT_SAYS = { handover: "hands this to", ask: "asks", answer: "answers" };
const WAITING = { thinking: "Thinking…", working: "Working on it…" };

/** The user's words stand in quotes, not a picture's or a file's. */
const Asked = ({ m }) => (
  <div className="ch-asked">
    <span className="sp-sr">You: </span>
    {m.image && <img src={m.image} alt="The photo you sent" />}
    {m.text && <p className="ph-q">{m.text}</p>}
    {m.note && <Note>{m.note}</Note>}
  </div>
);

/** One agent talking to another (brain/agents.ts agentMessage). */
function Agents({ m }) {
  const from = agentById(m.from);
  const to = agentById(m.to);
  const on = (a) => (a.pc && a.id !== "research" ? " on your PC" : "");
  return (
    <div className="ch-agents">
      <Note>{`${from.name}${on(from)} ${AGENT_SAYS[m.kind] || "to"} ${to.name}${on(to)}`}</Note>
      <p>{m.text}</p>
      {m.items?.length > 0 && (
        <ul>
          {m.items.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Memoized: while an answer streams only its own message is a new object.
const Turn = memo(function Turn({ m, runAction, onCopy, onOpenTasks, onStopTask }) {
  if (m.role === "agents") return <Agents m={m} />;
  if (m.role === "user") return <Asked m={m} />;
  if (m.streaming && !m.text && !m.toolActivity?.length) return null;
  return (
    <div className="ph-a ph-a--earlier ch-answer">
      <span className="sp-sr">JARVIS: </span>
      <ChatToolActivity
        rows={m.toolActivity}
        finished={m.finalized === true}
        onOpenTasks={onOpenTasks}
        onStopTask={onStopTask}
      />
      {m.activityUnavailable && (
        <p className="chat-tools-overview">What I ran for this isn’t kept any more.</p>
      )}
      <ResponseRenderer text={m.text} actions={m.actions} runAction={runAction} />
      {!m.streaming && m.text && (
        <button
          type="button"
          className="ch-copy"
          aria-label="Copy the answer"
          onClick={() => onCopy(m.text)}
        >
          <Icon name="copy" size={20} />
        </button>
      )}
    </div>
  );
});

/** Follow the newest words, unless the user scrolled up to read. */
function useFollow(messages, status) {
  const body = useRef(null);
  const stick = useRef(true);
  const [atEnd, setAtEnd] = useState(true);
  useEffect(() => {
    const el = body.current;
    if (!el?.addEventListener) return undefined;
    const onScroll = () => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      setAtEnd(stick.current);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    if (messages.at(-1)?.role === "user") stick.current = true;
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, status]);
  const toEnd = () =>
    body.current?.scrollTo?.({ top: body.current.scrollHeight, behavior: "smooth" });
  return { body, atEnd, toEnd };
}

function Chat({ onClose, nav, chat }) {
  const { messages = [], status, onSend, runAction, onNotify } = chat;
  const [more, setMore] = useState(false);
  const { body, atEnd, toEnd } = useFollow(messages, status);
  const asked = messages.some((m) => m.role === "user");
  const latest = messages.at(-1);
  const running = latest?.toolActivity?.some((row) => LIVE_TOOL_STATES.has(row.state));
  const waiting = status === "thinking" && running ? WAITING.working : WAITING[status];
  const copy = useRef(null);
  useEffect(() => {
    copy.current = (text) =>
      navigator.clipboard
        ?.writeText(text)
        .then(() => onNotify?.("Copied"))
        .catch(() => onNotify?.("Couldn’t copy it"));
  });
  const [onCopy] = useState(() => (text) => void copy.current(text));
  const then = (run) => () => {
    setMore(false);
    run();
  };

  return (
    <>
      <Sheet
        open
        title="Chat"
        className="ch-chat"
        bodyRef={body}
        onClose={onClose}
        actions={
          <>
            <HeaderButton icon="more" label="More" onClick={() => setMore(true)} />
            <button type="button" className="pg-tool" onClick={() => chat.onNewChat()}>
              New chat
            </button>
          </>
        }
        footer={
          <>
            {!atEnd && (
              <button type="button" className="ch-end" onClick={toEnd}>
                <Icon name="arrowDown" size={18} />
                Latest
              </button>
            )}
            {chat.conversationMode && (
              <div className="ch-mode" role="status">
                <span>Short, spoken-style replies are on</span>
                <button
                  type="button"
                  className="pg-link"
                  onClick={() => chat.onConversationMode(false)}
                >
                  Turn off
                </button>
              </div>
            )}
            {chat.agentMode && (
              <AgentRow
                active={chat.activeAgent}
                pcPaired={chat.pcPaired}
                onPick={chat.onPickAgent}
              />
            )}
            <TalkBar chat={chat} />
          </>
        }
      >
        <div className="ch-thread" aria-live="polite">
          {messages.map((m) => (
            <Turn
              key={m.id}
              m={m}
              runAction={runAction}
              onCopy={onCopy}
              onOpenTasks={nav.today}
              onStopTask={chat.onStopTask}
            />
          ))}
          {chat.providerRequired && asked && latest?.role === "jarvis" && (
            <div className="ch-setup">
              <Voice>To answer that I need an AI key. Your chat stays here.</Voice>
              <button type="button" className="pg-main" onClick={() => nav.settings("keys")}>
                Set up an AI provider
              </button>
            </div>
          )}
          {!asked && (
            <div>
              <Voice>
                {chat.wakeOn
                  ? "Ask me anything: type below, press the orb, or say “Hey Jarvis”."
                  : "Ask me anything: type below or press the orb."}
              </Voice>
              <div className="pg-g3">
                {STARTERS.map((t) => (
                  <Row key={t} say title={t} onClick={() => void onSend(t)} />
                ))}
              </div>
            </div>
          )}
          {waiting && !(latest?.role === "jarvis" && latest.text) && (
            <p className="ch-wait" role="status">
              {waiting}
            </p>
          )}
        </div>
      </Sheet>
      <Sheet open={more} low title="This chat" onClose={() => setMore(false)}>
        <Row title="Your other chats" onClick={then(nav.chats)} />
        {chat.onConversationMode && (
          <Switch
            title="Conversation mode"
            sub="Short, spoken-style replies"
            on={chat.conversationMode}
            onChange={chat.onConversationMode}
          />
        )}
        {chat.onToggleAgents && (
          <Switch
            title="Pick who answers"
            sub="A row of helpers over the bar. I choose unless you do."
            on={chat.agentMode}
            onChange={chat.onToggleAgents}
          />
        )}
      </Sheet>
    </>
  );
}

export default function Conversation(props) {
  return props.open ? <Chat {...props} /> : null;
}
