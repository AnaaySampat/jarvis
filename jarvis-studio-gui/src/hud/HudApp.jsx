import HeaderTools from "./HeaderTools";
/* HudApp.jsx — the home screen, as on the desktop (its hud/HudApp.jsx): a header
   (logo + quick controls), JARVIS at the centre (time, the orb, what it's doing, its
   last reply and an ask box) and the live cards. A phone stacks it in one scrolling
   column: a small orb that only shows status, the last answer in place (result cards
   included), the cards, and one bar at the bottom to type or talk. Chat, Memory,
   Skills and Ideas are in the top bar's ☰ (MobileQuickControls). App owns every
   open/collapse state so JARVIS can drive the screen by voice; `screen` (Customize)
   holds the look (colours, font, corners, glow, card style, centrepiece, gauges,
   background) and the layout (density, which cards show, and in what order). */

import { useState, useEffect, useCallback, useRef } from "react";
import { IS_MOBILE } from "../hooks/useAssistant";
import "./hud.css";
import "./home.css";
import "./ironman.css";
import "./responsive.css";
import Orb from "./Orb";
import Reactor, { Waveform } from "./Reactor";
import Icon from "../components/Icon";
import { DEFAULT_TELEMETRY } from "./hudConstants";
import {
  SystemWidget,
  PowerWidget,
  AgendaWidget,
  WeatherWidget,
  NetworkWidget,
  LogWidget,
  ReadinessWidget,
  RoutinesWidget,
} from "./widgets";
import {
  SkillsOverlay,
  CapabilitiesOverlay,
  PowerOverlay,
  MemoryOverlay,
  ChatOverlay,
  AgentRow,
} from "./HudPanels";
import { agentById } from "../brain/agents";
import { stripMarkdownForSpeech } from "../brain/formatting";
import { panelShown } from "../brain/mobile/screenConfig";
import AppControlGuide from "../components/AppControlGuide";
import ResponseRenderer from "../components/ResponseRenderer";

// On a phone the orb is only a status light: the button in the bottom bar talks and stops.
const STATUS_TEXT = IS_MOBILE
  ? {
      idle: ["Standing by", "Say “Hey Jarvis”, or tap the mic."],
      listening: ["Listening…", "Go ahead. It sends when you stop talking."],
      thinking: ["Thinking…", "Tap the stop button to cancel."],
      speaking: ["Speaking", "Tap the stop button to quiet it."],
      working: ["Working on it…", "Tap the stop button to cancel."],
    }
  : {
      idle: ["Standing by", "Say “Hey Jarvis”, or click the orb."],
      listening: ["Listening…", "Go ahead. Click the orb to cancel."],
      thinking: ["Thinking…", "Click the orb to stop."],
      speaking: ["Speaking", "Click the orb to stop."],
      working: ["Working on it…", "Click the orb to stop."],
    };

// Ones that run at once with no AI model, no key and no app control (directCommands.ts),
// so a first tap works on a fresh install.
const STARTERS = ["Turn on the flashlight", "Set a timer for 5 minutes", "Open YouTube"];

const plain = (text) => stripMarkdownForSpeech(text || "").replace(/\s+/g, " ");

function greeting(h) {
  return h < 5
    ? "Good evening"
    : h < 12
      ? "Good morning"
      : h < 17
        ? "Good afternoon"
        : "Good evening";
}

/* Ticks on its own so the rest of the screen doesn't re-render every second. */
function HeroClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const parts = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" }).formatToParts(
    now,
  );
  const time = parts
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim();
  const period = parts.find((p) => p.type === "dayPeriod")?.value;
  return (
    <div className="hero-clock">
      <div className="hero-greet">{greeting(now.getHours())}</div>
      <div className="hero-time">
        {time}
        {period && <span>{period}</span>}
      </div>
      <div className="hero-date">
        {now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}
      </div>
    </div>
  );
}

/* The ask box: a message goes straight to JARVIS and the reply appears above it. On a
   phone (`merged`) its one round button is also the only talk button: Talk when empty,
   Send once something is typed, Send now while listening, Stop while JARVIS is busy. */
export function AskBar({ onSend, onListen, onStop, status, busy, placeholder, merged }) {
  const [text, setText] = useState("");
  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    onSend(t);
    setText("");
  };
  if (merged) {
    const typed = Boolean(text.trim());
    const [icon, label, run] = typed
      ? ["send", "Send", undefined]
      : busy
        ? ["stop", "Stop", onStop]
        : status === "listening"
          ? ["send", "Send now", onListen]
          : ["mic", "Talk", onListen];
    return (
      <form className="ask ask--merged" onSubmit={submit}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          aria-label="Ask JARVIS"
          enterKeyHint="send"
        />
        <button
          type={typed ? "submit" : "button"}
          className={`ask-go ask-go--${typed ? "typed" : busy ? "busy" : status}`}
          onClick={run}
          aria-label={label}
        >
          <Icon name={icon} size={22} strokeWidth={1.9} />
        </button>
      </form>
    );
  }
  return (
    <form className="ask" onSubmit={submit}>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label="Ask JARVIS"
        enterKeyHint="send"
      />
      <button
        type="button"
        className={`ask-btn${status === "listening" ? " is-on" : ""}`}
        onClick={onListen}
        aria-label={status === "listening" ? "Stop and send" : "Talk"}
      >
        <Icon name={status === "listening" ? "stop" : "mic"} size={17} />
      </button>
      <button
        type="submit"
        className="ask-btn ask-btn--send"
        disabled={!text.trim()}
        aria-label="Send"
      >
        <Icon name="send" size={17} />
      </button>
    </form>
  );
}

const NAV = [
  { id: "chat", label: "Chat", icon: "chat" },
  { id: "memory", label: "Memory", icon: "memory" },
  { id: "skills", label: "Skills", icon: "skills" },
  { id: "caps", label: IS_MOBILE ? "Ideas" : "Capabilities", icon: "caps" },
];

export function JarvisHUD({
  config,
  screen, // home-screen look & layout (see the header comment)
  onOpenHandsFree,
  toolbar, // the quick controls (App owns their state)
  // live data
  status = "idle",
  activeTask, // a running task {goal}, if any
  telemetry,
  weather,
  netInfo,
  schedule,
  messages = [],
  commands = [],
  onClearCommands,
  recordings = {},
  allowedDirs = [],
  // collapsible data-panel state (controlled by App so JARVIS can toggle them)
  panels = {},
  onTogglePanel,
  // overlays (App owns these so JARVIS can drive them too)
  chatOpen,
  setChatOpen,
  skillsOpen,
  setSkillsOpen,
  capsOpen,
  setCapsOpen,
  powerOpen,
  setPowerOpen,
  memoryOpen,
  setMemoryOpen,
  // memory view
  memory,
  onRemember,
  onForget,
  // handlers
  onSend,
  onStop,
  onOpenTasks,
  onStopTask,
  onReset,
  onUpload,
  runAction,
  onSaveDirs,
  onNotify,
  // conversation history ("Recents")
  conversations = [],
  onNewChat,
  onOpenConversation,
  onDeleteConversation,
  onRefreshConversations,
  onClearConversations,
  // phone: the Status card's sources, and where its rows lead
  sysInfo,
  appControlOn,
  pcConfig,
  pcState,
  tvConfig,
  onOpenSettings,
  onOpenRemote,
  onListen,
  conversationMode,
  onConversationMode,
  activeAgent,
  onPickAgent,
  onToggleAgents,
}) {
  const c = config;
  const d = telemetry || DEFAULT_TELEMETRY;
  const closeMemory = useCallback(() => setMemoryOpen(false), [setMemoryOpen]);
  const mainRef = useRef(null);
  // A Capabilities example on its way into the chat box. `n` makes tapping the same
  // example twice count as a new prefill.
  const [prefill, setPrefill] = useState(null);
  const [guideOpen, setGuideOpen] = useState(false); // AppControlGuide
  const tryExample = useCallback(
    (text) => {
      setPrefill((prev) => ({ text, n: (prev?.n ?? 0) + 1 }));
      setCapsOpen(false);
      setChatOpen(true);
    },
    [setCapsOpen, setChatOpen],
  );

  const p = (k, def = true) => (panels[k] === undefined ? def : panels[k]);
  const tog = (k) => (v) => onTogglePanel && onTogglePanel(k, v);

  // Screen config: the look, then the layout (visibility + order + density).
  const sc = screen || {};
  const vis = sc.panels || {};
  const order = sc.order || {
    left: ["system", "power", "agenda"],
    right: ["weather", "network", "terminal"],
  };
  const background = sc.background || "grid";
  const density = sc.density || "normal";
  const hudCards = sc.cards === "hud";
  const reactor = sc.core === "reactor";
  const Core = reactor ? Reactor : Orb;
  const rings = sc.gauges === "rings";
  const agentMode = Boolean(sysInfo?.agent_mode);
  const lookStyle = {
    "--ac": c.accent,
    "--ac2": c.accent2,
    "--h-r": `${sc.corners ?? 14}px`,
    "--glow": (sc.glow ?? 40) / 100,
    // the store only keeps a base64 image data: URL, so it can't break out of url("")
    ...(background === "image" && sc.image ? { "--bg-img": `url("${sc.image}")` } : {}),
  };
  const shown = (key) => (IS_MOBILE ? panelShown(vis, key) : vis[key] !== false);

  const CARDS = {
    system: (
      <SystemWidget
        key="system"
        d={d}
        live={!!telemetry}
        open={p("system")}
        onToggle={tog("system")}
        rings={rings}
      />
    ),
    power: (
      <PowerWidget key="power" d={d} open={p("power")} onToggle={tog("power")} rings={rings} />
    ),
    agenda: (
      <AgendaWidget
        key="agenda"
        items={schedule}
        open={p("agenda")}
        onToggle={tog("agenda")}
        runAction={runAction}
      />
    ),
    weather: (
      <WeatherWidget
        key="weather"
        weather={weather}
        open={p("weather")}
        onToggle={tog("weather")}
        onOpenLocation={() => onOpenSettings("location")}
      />
    ),
    network: (
      <NetworkWidget
        key="network"
        d={d}
        live={!!telemetry}
        netInfo={netInfo}
        open={p("network")}
        onToggle={tog("network")}
      />
    ),
    terminal: (
      <LogWidget
        key="terminal"
        commands={commands}
        onClear={onClearCommands}
        open={p("terminal", false)}
        onToggle={tog("terminal")}
      />
    ),
  };
  const column = (side) =>
    (order[side] || [])
      .filter(shown)
      // an empty agenda is a box saying so; on a phone, show it only once there's something on
      .filter((k) => !(IS_MOBILE && k === "agenda" && !schedule?.length))
      .map(
        (k) =>
          CARDS[k] && (
            <div key={k} data-gesture-card={k} style={{ display: "contents" }}>
              {CARDS[k]}
            </div>
          ),
      )
      .filter(Boolean);

  // A task from the PC or the operator runs without a turn of its own, so the status
  // can be idle while it works: the running task still says what JARVIS is doing.
  const shownStatus = status === "idle" && activeTask ? "working" : status;
  const [title, orbHint] = STATUS_TEXT[shownStatus] || STATUS_TEXT.idle;
  const wakeOff = IS_MOBILE && shownStatus === "idle" && sysInfo?.wake_word === false;
  const hint = (
    wakeOff ? (IS_MOBILE ? "Tap the mic to talk." : "Tap the orb to talk.") : orbHint
  ).replace("the orb", reactor ? "the reactor" : "the orb");
  const busy = shownStatus !== "idle" && shownStatus !== "listening";
  const lastReplyAt = messages.map((m) => m.role === "jarvis").lastIndexOf(true);
  const lastReply = lastReplyAt >= 0 ? messages[lastReplyAt] : null;
  const lastAsk = messages
    .slice(0, lastReplyAt >= 0 ? lastReplyAt : messages.length)
    .reverse()
    .find((m) => m.role === "user");
  const replyText = lastReply ? plain(lastReply.text) : "";
  const replyExtras = lastReply?.actions?.length || 0;
  const openNav = {
    chat: [chatOpen, () => setChatOpen(true)],
    memory: [memoryOpen, () => setMemoryOpen(true)],
    skills: [skillsOpen, () => setSkillsOpen(true)],
    caps: [capsOpen, () => setCapsOpen(true)],
  };
  const ask = (t) => {
    onSend(t);
    mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };
  const askBar = (
    <AskBar
      onSend={ask}
      onListen={onListen}
      onStop={onStop}
      status={status}
      busy={busy}
      merged={IS_MOBILE}
      placeholder={
        agentMode && activeAgent !== "auto"
          ? `Ask the ${agentById(activeAgent).name} agent…`
          : IS_MOBILE
            ? "Ask JARVIS"
            : "Ask JARVIS anything…"
      }
    />
  );
  const starters = !messages.some((m) => m.role === "user") && (
    <div className="hero-starters">
      {STARTERS.map((s) => (
        <button key={s} className="hero-starter" onClick={() => ask(s)}>
          {s}
        </button>
      ))}
    </div>
  );

  return (
    <div
      className={`hud home home--bg-${background} home--${density} home--font-${sc.font || "clean"} home--cards-${sc.cards || "clean"}${IS_MOBILE ? " home--phone" : ""}${IS_MOBILE && lastReply ? " home--answered" : ""}`}
      style={lookStyle}
    >
      <div className="home-bg" aria-hidden="true" />
      {hudCards && <div className="im-frame" aria-hidden="true" />}

      <header className="home-top">
        {!IS_MOBILE && (
          <button type="button" className="home-hands-free" onClick={onOpenHandsFree}>
            Activities
          </button>
        )}
        <div className="home-brand">
          <span className="home-logo" aria-hidden />
          <span className="home-name">JARVIS</span>
          {!IS_MOBILE && (
            <button
              type="button"
              className={`home-conn home-conn--btn${agentMode ? " is-on" : ""}`}
              onClick={onToggleAgents}
              aria-pressed={agentMode}
              title={
                agentMode
                  ? "Agent mode: each request goes to a specialist agent."
                  : "Simple mode. Click for agent mode."
              }
            >
              Agents
            </button>
          )}
        </div>
        {!IS_MOBILE && (
          <nav className="home-nav" aria-label="Menus">
            {NAV.map((n) => (
              <button
                key={n.id}
                className={`home-nav-btn${openNav[n.id][0] ? " is-on" : ""}`}
                data-gesture-safe="true"
                onClick={openNav[n.id][1]}
                title={n.label}
              >
                <Icon name={n.icon} size={16} />
                <span>{n.label}</span>
              </button>
            ))}
          </nav>
        )}
        <HeaderTools direct={IS_MOBILE}>{toolbar}</HeaderTools>
      </header>

      <main className="home-main" ref={mainRef}>
        <aside className="home-col home-col--left" aria-label="Cards">
          {IS_MOBILE && (
            <ReadinessWidget
              sysInfo={sysInfo}
              appControlOn={appControlOn}
              pcConfig={pcConfig}
              pcState={pcState}
              tvConfig={tvConfig}
              onOpenSettings={onOpenSettings}
              onOpenRemote={onOpenRemote}
              onOpenAppControl={() => setGuideOpen(true)}
            />
          )}
          {IS_MOBILE && <RoutinesWidget status={status} runAction={runAction} onSend={onSend} />}
          {column("left")}
        </aside>

        <section className="home-hero" aria-label="JARVIS">
          {!IS_MOBILE && <HeroClock />}
          <Core
            status={shownStatus}
            rgb={c.rgb}
            onClick={IS_MOBILE ? undefined : busy ? onStop : onListen}
            label={busy ? "Stop" : "Talk to JARVIS"}
          />
          <div className="hero-status" role="status">
            {hudCards && <Waveform status={shownStatus} />}
            <div className={`hero-title hero-title--${shownStatus}`}>
              <span className="hero-dot" />
              {IS_MOBILE && shownStatus === "idle" ? greeting(new Date().getHours()) : title}
            </div>
            <div className="hero-hint">
              {shownStatus === "working" && activeTask?.goal ? activeTask.goal : hint}
            </div>
          </div>

          {lastReply && IS_MOBILE && (
            <div className="hero-answer">
              {lastAsk && <p className="hero-answer-q">{plain(lastAsk.text)}</p>}
              <div className="hero-answer-a">
                {replyText || replyExtras ? (
                  <ResponseRenderer
                    text={lastReply.text}
                    actions={lastReply.actions}
                    runAction={runAction}
                  />
                ) : (
                  "…"
                )}
              </div>
              <button type="button" className="hero-reply-more" onClick={() => setChatOpen(true)}>
                Open conversation
                <Icon name="arrowRight" size={13} />
              </button>
            </div>
          )}
          {lastReply && !IS_MOBILE && (
            <button type="button" className="hero-reply" onClick={() => setChatOpen(true)}>
              {lastAsk && <span className="hero-reply-q">{plain(lastAsk.text)}</span>}
              <span className="hero-reply-a">
                {replyText ||
                  (lastReply.streaming
                    ? "…"
                    : replyExtras
                      ? "Done — see the result in the chat."
                      : "…")}
              </span>
              <span className="hero-reply-more">
                {replyExtras > 0 && `${replyExtras} result${replyExtras === 1 ? "" : "s"} · `}Open
                conversation
                <Icon name="arrowRight" size={13} />
              </span>
            </button>
          )}

          {agentMode && (
            <AgentRow
              active={activeAgent}
              pcPaired={Boolean(pcConfig?.host)}
              onPick={onPickAgent}
            />
          )}
          {!IS_MOBILE && askBar}
          {!IS_MOBILE && starters}
          {hudCards && (
            <div className="im-tag" aria-hidden="true">
              Just A Rather Very Intelligent System
            </div>
          )}
        </section>

        <aside className="home-col home-col--right" aria-label="More cards">
          {column("right")}
        </aside>
      </main>

      {IS_MOBILE && (
        <div className="home-composer">
          {starters}
          {askBar}
        </div>
      )}

      {/* ── overlays ── */}
      <SkillsOverlay
        onOpenHandsFree={onOpenHandsFree}
        open={skillsOpen}
        onClose={() => setSkillsOpen(false)}
        recordings={recordings}
        runAction={runAction}
        allowedDirs={allowedDirs}
        onSaveDirs={onSaveDirs}
      />
      <CapabilitiesOverlay open={capsOpen} onClose={() => setCapsOpen(false)} onTry={tryExample} />
      <PowerOverlay
        open={powerOpen}
        onClose={() => setPowerOpen(false)}
        runAction={runAction}
        d={d}
        appControlOn={appControlOn}
        onOpenAppControl={() => setGuideOpen(true)}
      />
      {IS_MOBILE && (
        <AppControlGuide
          open={guideOpen && !appControlOn}
          onClose={() => setGuideOpen(false)}
          runAction={runAction}
        />
      )}
      <MemoryOverlay
        open={memoryOpen}
        onClose={closeMemory}
        memory={memory}
        currentCount={messages.length}
        onRemember={onRemember}
        onForget={onForget}
        onOpenChat={() => {
          closeMemory();
          setChatOpen(true);
        }}
        onOpenConversation={(id) => {
          onOpenConversation(id);
          closeMemory();
          setChatOpen(true);
        }}
      />
      <ChatOverlay
        onOpenTasks={onOpenTasks}
        onStopTask={onStopTask}
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        status={status}
        messages={messages}
        onSend={onSend}
        onStop={onStop}
        onReset={onReset}
        onUpload={onUpload}
        runAction={runAction}
        onNotify={onNotify}
        conversations={conversations}
        onNewChat={onNewChat}
        onOpenConversation={onOpenConversation}
        onDeleteConversation={onDeleteConversation}
        onRefreshConversations={onRefreshConversations}
        onClearConversations={onClearConversations}
        prefill={prefill}
        providerRequired={Boolean(sysInfo?.needs_setup)}
        onSetupProvider={() => onOpenSettings("keys")}
        onListen={onListen}
        conversationMode={conversationMode}
        onConversationMode={onConversationMode}
        agentMode={agentMode}
        activeAgent={activeAgent}
        pcPaired={Boolean(pcConfig?.host)}
        onPickAgent={onPickAgent}
        onToggleAgents={onToggleAgents}
      />
    </div>
  );
}
