import HeaderTools from "./HeaderTools";
/* HudApp.jsx — the home screen, as on the desktop (its hud/HudApp.jsx): a header
   (logo + quick controls), JARVIS at the centre (time, the orb, what it's doing, its
   last reply and an ask box) and the live cards. A phone stacks it in one scrolling
   column of its own (PhoneHome.jsx): a greeting, the answer in place, and one bar at
   the bottom whose orb is the talk button. Chat, Memory, Skills and Ideas are in the
   top bar's ☰ (MobileQuickControls). App owns every
   open/collapse state so JARVIS can drive the screen by voice; `screen` (Customize)
   holds the look (colours, font, corners, glow, card style, centrepiece, gauges,
   background) and the layout (density, which cards show, and in what order). */

import {
  cloneElement,
  isValidElement,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { IS_MOBILE } from "../hooks/useAssistant";
import "./hud.css";
import "./home.css";
import "./ironman.css";
import "./responsive.css";
import Orb from "./Orb";
import Reactor, { Waveform } from "./Reactor";
import Depth from "./Depth";
import Icon from "../components/Icon";
import { useSheetOpen } from "../components/sheetOpen";
import { LIVE_TOOL_STATES } from "../hooks/chatToolActivity";
import { DEFAULT_TELEMETRY } from "./hudConstants";
import {
  SystemWidget,
  PowerWidget,
  AgendaWidget,
  WeatherWidget,
  NetworkWidget,
  LogWidget,
} from "./widgets";
import { greeting, lowBattery, readinessRows, runRoutine, wakeActive } from "./homeData";
import { isOffline } from "../brain/tools/httpClient";
import { androidPlatform } from "../brain/platform";
import PhoneHome, { Composer, Rise } from "./PhoneHome";
import HomeStage from "./HomeStage";
import { readable } from "./homeOrb/colour";
import WaitingSheet from "./WaitingSheet";
import { chatThread, homeView } from "./homeView";
import { useHomeFeed } from "./useHomeFeed";
import { useHomeRest } from "./useHomeRest";
import HomePet from "../pet/HomePet";
import { useCompanionSync, usePetEnabled } from "../pet/usePet";
import { listRoutines } from "../brain/schedule/routines";
import {
  SkillsOverlay,
  CapabilitiesOverlay,
  PowerOverlay,
  MemoryOverlay,
  ChatOverlay,
  AgentRow,
} from "./HudPanels";
import { agentById } from "../brain/agents";
import { onlyVisual, stripMarkdownForSpeech } from "../brain/formatting";
import { DEFAULT_LOOK, panelShown } from "../brain/mobile/screenConfig";
import AppControlGuide from "../components/AppControlGuide";

const STATUS_TEXT = {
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

/* The ask box: a message goes straight to JARVIS and the reply appears above it. */
function AskBar({ onSend, onWarm, onListen, status, placeholder }) {
  const [text, setText] = useState("");
  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    // Not sent (JARVIS is still working on the last request): the words come back.
    void Promise.resolve(onSend(t)).then((sent) => {
      if (sent === false) setText((now) => now || t);
    });
  };
  return (
    <form className="ask" onSubmit={submit}>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={onWarm}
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
  onMemoryChanged,
  // handlers
  onSend,
  onWarm,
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
  onOpenChats, // phone: the page of saved chats
  onOpenRoutines, // phone: the page of automations
  // phone: the Status card's sources, and where its rows lead
  sysInfo,
  appControlOn,
  // Blip's status light and privacy indicator (src/pet/): the gesture camera, a phone
  // task reading another app, and how long every model is resting (a function)
  cameraOn = false,
  phoneTaskActive = false,
  modelsRestMs,
  pcConfig,
  pcState,
  tvConfig,
  onOpenSettings,
  onOpenRemote,
  onListen,
  onCancelListen,
  wakeRecording = false,
  conversationMode,
  onConversationMode,
  searchNext,
  onSearchNext,
  activeAgent,
  onPickAgent,
  onToggleAgents,
  // a sheet, Settings or setup is over the home: the WebGL views stop drawing
  covered = false,
  // The phone's pages (pages/PhonePages.jsx), given what only the home knows. `feedShown`:
  // one of them shows the home's feed, so it is read on though the home is covered.
  pages,
  feedShown = false,
  prefill: words, // {text, n}: words chosen on one of them, for the bar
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
  const background = sc.background || DEFAULT_LOOK.background;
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
      // the phone home says the weather and the next agenda item in words
      .filter((k) => !(IS_MOBILE && (k === "weather" || k === "agenda")))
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
  // On the phone a turn whose tools are running is working, not thinking, everywhere at once.
  const toolRuns =
    IS_MOBILE &&
    status === "thinking" &&
    messages[messages.length - 1]?.toolActivity?.some((r) => LIVE_TOOL_STATES.has(r.state));
  const apart = status === "idle" && Boolean(activeTask);
  const shownStatus = apart || toolRuns ? "working" : status;
  const petOn = usePetEnabled();
  // The same Blip beside the STOP during a phone task (CompanionOverlay.kt).
  useCompanionSync(c.accent, IS_MOBILE);
  const [title, orbHint] = STATUS_TEXT[shownStatus] || STATUS_TEXT.idle;
  const hint = orbHint.replace("the orb", reactor ? "the reactor" : "the orb");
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
    const sent = onSend(t);
    mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    return sent;
  };
  /* ── the phone's home ── */
  const homeRef = useRef(null);
  const [typing, setTyping] = useState(false);
  const [waitingOpen, setWaitingOpen] = useState(null); // {id}: the one that was tapped
  const [fits, setFits] = useState(true); // the orb has room in the page (HomeStage)
  const [light, setLight] = useState(null); // the orb's second colour, for its glow
  // A sheet over the home hides it as much as another screen does.
  const sheetOpen = useSheetOpen();
  const hidden = covered || (IS_MOBILE && sheetOpen);
  const thread = useMemo(() => chatThread(messages), [messages]);
  // By the chat's own status: a task from elsewhere doesn't bring an old chat back.
  const [resting, showChat] = useHomeRest(thread, status, IS_MOBILE);
  const routines = IS_MOBILE ? listRoutines() : [];
  const feed = useHomeFeed({
    enabled: IS_MOBILE,
    paused: covered && !feedShown,
    weather,
    routines,
    activeTask: IS_MOBILE ? activeTask : null,
    toFix: IS_MOBILE
      ? readinessRows({
          sysInfo,
          appControlOn,
          pcConfig,
          pcState,
          tvConfig,
          onOpenSettings,
          onOpenRemote,
          onOpenAppControl: () => setGuideOpen(true),
          offline: isOffline(),
          onOpenNetwork: () => void androidPlatform.system.control("wifi"),
        }).filter((r) => r.tone === "warn")
      : [],
    onOpenWaiting: (id) => setWaitingOpen({ id: id ?? null }),
  });
  const view = homeView({ status: shownStatus, thread, resting, typing });
  // The orb stands in the bar unless the home has a bigger place for it.
  const orbInBar = (view.name === "chat" && !view.rise) || !fits;
  const { now: feedNow, events: feedEvents, task: feedTask } = feed;
  const orbRings = useMemo(
    () => ({
      hello: feedEvents?.length ? { kind: "day", now: feedNow, events: feedEvents } : null,
      working: feedTask && {
        kind: "steps",
        done: feedTask.done,
        total: feedTask.total,
        running: true,
      },
    }),
    [feedNow, feedEvents, feedTask],
  );

  const bigCore = reactor && (
    <Reactor
      status={shownStatus}
      rgb={c.rgb}
      paused={hidden}
      onClick={busy ? onStop : onListen}
      label={busy ? "Stop" : shownStatus === "listening" ? "Send now" : "Talk to JARVIS"}
    />
  );

  // The user's colour, never too dark to read: here, and for the sheets outside the home.
  const accent = readable(c.accent);
  useEffect(() => {
    if (IS_MOBILE) document.documentElement.style.setProperty("--accent-readable", accent);
  }, [accent]);

  const agentPlaceholder =
    agentMode && activeAgent !== "auto" ? `Ask the ${agentById(activeAgent).name} agent…` : "";
  const agentRow = agentMode && (
    <AgentRow active={activeAgent} pcPaired={Boolean(pcConfig?.host)} onPick={onPickAgent} />
  );

  return (
    <div
      className={`hud home home--bg-${background} home--${density} home--font-${sc.font || "clean"} home--cards-${sc.cards || "clean"}${IS_MOBILE ? ` home--phone home--on-${view.name}${reactor ? "" : " home--orb"}` : ""}`}
      style={
        IS_MOBILE
          ? { ...lookStyle, "--j-accent": accent, ...(light && { "--j-light": light }) }
          : lookStyle
      }
      ref={homeRef}
    >
      <div className="home-bg" aria-hidden="true">
        {/* The phone's own orb is its 3D: the old background only stays behind the reactor. */}
        {background === "3d" && (!IS_MOBILE || reactor) && (
          <Depth
            status={shownStatus}
            rgb={c.rgb}
            lift={IS_MOBILE ? 0.42 : 0}
            paused={hidden || lowBattery(d)}
          />
        )}
      </div>
      {/* Under everything that is read or tapped: its light must not tint the words. */}
      {IS_MOBILE && !reactor && (
        <HomeStage
          rootRef={homeRef}
          rings={orbRings}
          accent={c.accent}
          paused={hidden}
          onLight={setLight}
          onFits={setFits}
        />
      )}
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
        <HeaderTools direct={IS_MOBILE}>
          {/* Saves this chat to Recent chats and starts an empty one, on both screens. */}
          {IS_MOBILE && view.name === "chat" && isValidElement(toolbar)
            ? cloneElement(toolbar, { onNewChat: shownStatus === "idle" ? onNewChat : undefined })
            : toolbar}
        </HeaderTools>
      </header>

      <main className="home-main" ref={mainRef}>
        {IS_MOBILE ? (
          <>
            <PhoneHome
              status={shownStatus}
              view={view}
              thread={thread}
              feed={feed}
              ring={Boolean(orbRings.hello)}
              bigCore={bigCore}
              onCheckSetup={() => onOpenSettings("doctor")}
              routines={routines}
              onAsk={ask}
              onSend={onSend}
              runAction={runAction}
              onOpenChat={() => setChatOpen(true)}
              onShowChat={showChat}
              agentRow={agentRow}
              onOpenTasks={onOpenTasks}
              onStopTask={onStopTask}
              onOpenHistory={onOpenChats}
              onOpenIdeas={() => setCapsOpen(true)}
              onCloseTyping={() => {
                document.activeElement?.blur?.();
                setTyping(false);
              }}
              apart={apart}
              bySelf={wakeRecording}
              fits={fits}
              onListen={onListen}
              hasHistory={conversations.length > 0}
            />
            {view.name === "hello" && (column("left").length > 0 || column("right").length > 0) && (
              <div className="ph-cards">
                {column("left")}
                {column("right")}
              </div>
            )}
          </>
        ) : (
          <>
            <aside className="home-col home-col--left" aria-label="Cards">
              {column("left")}
            </aside>

            <section className="home-hero" aria-label="JARVIS">
              <HeroClock />
              <Core
                status={shownStatus}
                rgb={c.rgb}
                paused={covered}
                onClick={busy ? onStop : onListen}
                label={busy ? "Stop" : "Talk to JARVIS"}
              />
              <div className="hero-status" role="status">
                {hudCards && <Waveform status={shownStatus} />}
                <div className={`hero-title hero-title--${shownStatus}`}>
                  <span className="hero-dot" />
                  {title}
                </div>
                <div className="hero-hint">
                  {shownStatus === "working" && activeTask?.goal ? activeTask.goal : hint}
                </div>
              </div>

              {lastReply && (
                <button type="button" className="hero-reply" onClick={() => setChatOpen(true)}>
                  {lastAsk && <span className="hero-reply-q">{plain(lastAsk.text)}</span>}
                  <span className="hero-reply-a">
                    {replyText ||
                      (lastReply.streaming
                        ? "…"
                        : replyExtras
                          ? "Done — see the result in the chat."
                          : onlyVisual(lastReply.text)
                            ? "See the answer in the chat."
                            : "…")}
                  </span>
                  <span className="hero-reply-more">
                    {replyExtras > 0 && `${replyExtras} result${replyExtras === 1 ? "" : "s"} · `}
                    Open conversation
                    <Icon name="arrowRight" size={13} />
                  </span>
                </button>
              )}

              {agentRow}
              <AskBar
                onSend={ask}
                onWarm={onWarm}
                onListen={onListen}
                status={status}
                placeholder={agentPlaceholder || "Ask JARVIS anything…"}
              />
              {!messages.some((m) => m.role === "user") && (
                <div className="hero-starters">
                  {STARTERS.map((s) => (
                    <button key={s} className="hero-starter" onClick={() => ask(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              )}
              {hudCards && (
                <div className="im-tag" aria-hidden="true">
                  Just A Rather Very Intelligent System
                </div>
              )}
            </section>

            <aside className="home-col home-col--right" aria-label="More cards">
              {column("right")}
            </aside>
          </>
        )}
      </main>

      {IS_MOBILE && view.rise && (
        <Rise
          listening={shownStatus === "listening"}
          bySelf={wakeRecording}
          own={bigCore}
          onListen={onListen}
        />
      )}
      {IS_MOBILE && (
        <Composer
          Core={reactor ? Reactor : null}
          orbHere={orbInBar}
          bySelf={wakeRecording}
          onTyping={setTyping}
          onCancelListen={onCancelListen}
          rgb={c.rgb}
          paused={hidden}
          status={shownStatus}
          busy={busy}
          wakeOn={wakeActive(sysInfo)}
          placeholder={agentPlaceholder}
          onSend={ask}
          onWarm={onWarm}
          onListen={onListen}
          onStop={onStop}
          pet={
            petOn && (
              <HomePet
                className="ph-pet"
                status={shownStatus}
                messages={messages}
                paused={covered}
                facts={{
                  wakeWord: sysInfo?.wake_word !== false,
                  camera: cameraOn,
                  appControl: appControlOn ?? null,
                  pc: pcConfig ? pcState || "offline" : "idle",
                  modelsRestMs,
                  phoneTask: phoneTaskActive,
                }}
                onAction={(action) =>
                  ({
                    app_control: () => setGuideOpen(true),
                    pc: onOpenRemote,
                    models: () => onOpenSettings("models"),
                    voice: () => onOpenSettings("voice"),
                    gestures: onOpenHandsFree,
                  })[action]?.()
                }
              />
            )
          }
          more={{
            routines,
            runRoutine: (name) => runRoutine(runAction, onSend, name),
            onPhoto: onUpload,
            searchNext,
            onSearchNext,
            onOpenRoutines,
          }}
          prefill={words}
        />
      )}

      {IS_MOBILE && (
        <WaitingSheet
          open={Boolean(waitingOpen)}
          only={waitingOpen?.id ?? null}
          onClose={() => setWaitingOpen(null)}
          waiting={feed.waiting}
        />
      )}

      {/* ── overlays ── */}
      {IS_MOBILE && (
        <AppControlGuide
          open={guideOpen && !appControlOn}
          onClose={() => setGuideOpen(false)}
          runAction={runAction}
        />
      )}
      {IS_MOBILE ? (
        pages?.({
          feed,
          phone: { d, appControlOn, onOpenAppControl: () => setGuideOpen(true) },
        })
      ) : (
        <>
          <SkillsOverlay
            onOpenHandsFree={onOpenHandsFree}
            open={skillsOpen}
            onClose={() => setSkillsOpen(false)}
            recordings={recordings}
            runAction={runAction}
            allowedDirs={allowedDirs}
            onSaveDirs={onSaveDirs}
          />
          <CapabilitiesOverlay
            open={capsOpen}
            onClose={() => setCapsOpen(false)}
            onTry={tryExample}
            status={status}
            runAction={runAction}
            onSend={onSend}
          />
          <PowerOverlay
            open={powerOpen}
            onClose={() => setPowerOpen(false)}
            runAction={runAction}
            d={d}
            appControlOn={appControlOn}
            onOpenAppControl={() => setGuideOpen(true)}
          />
          <MemoryOverlay
            pcPaired={Boolean(pcConfig?.host)}
            open={memoryOpen}
            onClose={closeMemory}
            memory={memory}
            currentCount={messages.length}
            onRemember={onRemember}
            onForget={onForget}
            onMemoryChanged={onMemoryChanged}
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
            onWarm={onWarm}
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
            wakeOn={wakeActive(sysInfo)}
            onPickAgent={onPickAgent}
            onToggleAgents={onToggleAgents}
          />
        </>
      )}
    </div>
  );
}
