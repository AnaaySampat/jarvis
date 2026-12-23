import QuickStart from "./components/QuickStart";
import { useQuickStart } from "./hooks/useQuickStart";
import { useLocalExploration } from "./hooks/useLocalExploration";
import { useState, useEffect, useMemo, useCallback } from "react";
import { flushSync } from "react-dom";
import { useAssistant, IS_MOBILE } from "./hooks/useAssistant";
import { JarvisHUD } from "./hud/HudApp";
import { wakeActive } from "./hud/homeData";
import { DEFAULT_DIRECTION } from "./hud/hudConstants";
import Settings from "./components/Settings";
import UpdateDialog from "./components/UpdateDialog";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { useGestureModes } from "./gestures/useGestureModes";
import { androidGestureHost } from "./gestures/androidHost";
import { nativeGestureCamera } from "./brain/platform/gestures";
import GestureWorkspace from "./gestures/GestureWorkspace";
import { inTauri } from "./brain/tools/httpClient";
import Onboarding from "./components/Onboarding";
import MobileOnboarding from "./components/MobileOnboarding";
import PhonePages from "./pages/PhonePages";
import { PageBarContext } from "./components/pageBar";
import MobileQuickControls from "./components/MobileQuickControls";
import { ArtifactsPage } from "./components/Artifacts";
import JarvisDocs from "./components/docs/JarvisDocs";
import TaskPasskeyPrompt from "./components/TaskPasskeyPrompt";
import RemoteDesktop from "./components/RemoteDesktop";
import SetupProgress from "./components/SetupProgress";
import BootOverlay from "./components/BootOverlay";
import Customize from "./components/Customize";
import AgentActivity from "./components/AgentActivity";
import CommandPalette from "./components/CommandPalette";
import AssistSheet from "./components/AssistSheet";
import { agentById, agentsFor } from "./brain/agents";
import { listRoutines } from "./brain/schedule/routines";
import { ACTIVE_TASK_STATES, activeTaskBanner } from "./hooks/taskCenter";
import { syncBrowserPanel } from "./components/browserPanelWindow";
import { syncControlOverlay } from "./components/controlOverlayWindow";
import Icon from "./components/Icon";
import PhoneMessageWords from "./components/PhoneMessageWords";
import { ChatFixContext } from "./components/chatFix";
import { MAX_VISIBLE_WARNINGS } from "./hooks/brain/useWarnings";

// Section name (as JARVIS says it) → panels-state key. Module-scope constant —
// it never changes, so there's no reason to rebuild it on every render.
const SECTION_KEY = {
  system: "system",
  power_panel: "power",
  weather: "weather",
  network: "network",
  agenda: "agenda",
  schedule: "agenda",
  terminal: "terminal",
};

// Settings pages the command palette opens directly (ids from Settings.jsx).
const SETTINGS_PAGES = [
  ["models", "Intelligence", "spark", "provider model llm vertex gemini groq"],
  ["keys", "API Keys", "key", "groq gemini openrouter credentials"],
  ["routing", "Routing & Quota", "route", "rate limit benched rank"],
  ["voice", "Voice", "volume", "wake word speech tts"],
  ["gestures", "Activities & gestures", "camera", "hand gesture camera practice motion hands free"],
  ...(IS_MOBILE ? [["skills", "Skills", "spark", "import upload instructions markdown"]] : []),
  ["interface", "Interface", "layout", "home screen customize look"],
  ["files", "Files", "folder", "storage folder"],
  ["location", "Location", "globe", "location city weather gps"],
  ["calendar", "Calendar", "calendar", "agenda sync events"],
  ["linked", "Devices", "phone", "pc whatsapp telegram paired"],
  ["diagnostics", "System", "wrench", "diagnostics logs version"],
];

// Mid-task clarify dialog: the autopilot hit genuine ambiguity and asked ONE
// question. Holds its own input state so typing doesn't re-render the whole app.
function ClarifyPrompt({ request, onRespond }) {
  const [answer, setAnswer] = useState(""); // fresh per question: the caller keys on its id
  if (!request) return null;
  const submit = () => onRespond(request.id, answer.trim(), request.taskId);
  return (
    <div className="perm-overlay">
      <div className="perm-dialog" role="alertdialog" aria-label="JARVIS needs your input">
        <div className="perm-icon">
          <Icon name="help" size={26} />
        </div>
        <div className="perm-kicker">JARVIS needs an answer</div>
        <div className="perm-desc">{request.question}</div>
        <input
          className="clarify-input"
          autoFocus
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && answer.trim()) submit();
          }}
          placeholder="Type your answer…"
        />
        <div className="perm-actions">
          <button className="perm-deny" onClick={() => onRespond(request.id, "", request.taskId)}>
            Skip
          </button>
          <button className="perm-approve" disabled={!answer.trim()} onClick={submit}>
            Send
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [exploring, exploreLocal] = useLocalExploration();
  const quickStart = useQuickStart();
  const showQuickStart = IS_MOBILE && quickStart.open;
  const {
    status,
    messages,
    warnings,
    sysInfo,
    isConnected,
    appControlOn,
    telemetry,
    netInfo,
    weather,
    schedule,
    uiCommand,
    permissionRequest,
    clarifyRequest,
    phoneApproval,
    resolvePhoneApproval,
    editPhoneApproval,
    holdPhoneApproval,
    phoneChoice,
    resolvePhoneChoice,
    muted,
    commands,
    clearCommands,
    recordings,
    browserState,
    controlState,
    screen,
    conversationMode,
    overlay,
    agentTasks,
    taskCenterTasks,
    turnTimings,
    taskCenterActive,
    conversations,
    memory,
    listMemory,
    rememberFact,
    forgetMemory,
    setupProgress,
    dismissWarning,
    clearAgentTasks,
    sendConfig,
    refreshModels,
    rerankModels,
    repairSetup,
    selfTest,
    sendMessage,
    activeAgent,
    pickAgent,
    resetConversation,
    newConversation,
    openConversation,
    deleteConversation,
    listConversations,
    clearConversations,
    sendManualLocation,
    triggerListen,
    stopSpeech,
    stopControl,
    finishListen,
    pttStart,
    cancelListen,
    wakeRecording,
    gesturePcAction,
    respondPermission,
    pcPasskeyRequest,
    respondPcPasskey,
    respondClarify,
    setMute,
    runAction,
    setBrowserOpen,
    sendUpload,
    sendScreen,
    setConversationModeOn,
    searchNext,
    setSearchNext,
    wsSend,
    pcConfig,
    pcState,
    pcTools,
    deviceLink,
    mcp,
    pairPC,
    unpairPC,
    tvConfig,
    pairTV,
    unpairTV,
    castConfig,
    castFound,
    castScanning,
    findCast,
    pickCast,
    forgetCast,
    setPcCommandMode,
    screenState,
    screenDetail,
    screenStream,
    controlArmed,
    controlSecondsLeft,
    startScreen,
    stopScreen,
    armControl,
    disarmControl,
    sendRemoteInput,
    phoneTaskActive,
    modelsRestMs,
    stopPhoneTask,
    stopTask,
    stopAllTasks,
    checkWorkflowTask,
    resumeWorkflowTask,
    assistCompact,
    leaveAssist,
    warmUp,
  } = useAssistant();

  // Opened by the assistant gesture: a sheet over the app the user was in (AssistSheet).
  // Nothing works before setup, so then it shows the whole app instead.
  useEffect(() => {
    document.documentElement.classList.toggle("assist-compact", Boolean(assistCompact));
    if (assistCompact && sysInfo.needs_setup) void leaveAssist(true);
  }, [assistCompact, sysInfo.needs_setup, leaveAssist]);

  const unifiedTasks = taskCenterTasks || agentTasks || [];
  const anyTaskActive =
    taskCenterActive ?? unifiedTasks.some((task) => ACTIVE_TASK_STATES.has(task.status));
  const taskBanner = activeTaskBanner(unifiedTasks);

  // App owns the overlay state so JARVIS can drive them via ui_action too.
  const [chatOpen, setChatOpen] = useState(false);
  // While the words of a waiting message are being edited, Send stays off and the card's
  // wait is held (useTaskCenter's holdPhoneApproval). Stable: PhoneMessageWords calls it
  // from an effect cleanup keyed on it.
  const [editingWords, setEditingWords] = useState(false);
  const onEditingWords = useCallback(
    (editing) => {
      setEditingWords(editing);
      holdPhoneApproval?.(editing);
    },
    [holdPhoneApproval],
  );
  const [showSettings, setShowSettings] = useState(false);
  const [handsFreeOpen, setHandsFreeOpen] = useState(false);
  const closeHandsFree = useCallback(() => setHandsFreeOpen(false), []);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState(null); // a page to open Settings on
  const openSettings = useCallback((page = null) => {
    if (page === "gestures") {
      setChatOpen(false);
      setSkillsOpen(false);
      setShowSettings(false);
      setHandsFreeOpen(true);
      return;
    }
    setHandsFreeOpen(false);
    setSettingsPage(page);
    setShowSettings(true);
  }, []);
  const [capsOpen, setCapsOpen] = useState(false);
  const [powerOpen, setPowerOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false); // Remote-PC pairing (mobile)
  const openRemote = useCallback(() => setRemoteOpen(true), []);
  const [screenOpen, setScreenOpen] = useState(false); // Remote-desktop live view (mobile)
  // The phone's menu and the pages only it has (pages/PhonePages.jsx).
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [words, setWords] = useState(null); // {text, n}: chosen on a page, for the home's bar
  const gestureHost = useMemo(
    () =>
      androidGestureHost({
        listen: triggerListen,
        pttStart,
        finishListen,
        cancelListen,
        stopSpeech,
        runAction,
        pcAction: gesturePcAction,
        sendMessage,
        isReady: () => status === "idle" && !anyTaskActive,
        order: screen?.order || {
          left: ["system", "power", "agenda"],
          right: ["weather", "network", "terminal"],
        },
        sendScreen,
        availability: {
          pc: {
            ready: controlArmed,
            detail: controlArmed
              ? "PC control is armed for this session."
              : "Open your PC live view and arm control before using slide gestures.",
            setupLabel: "Open PC live view",
            setup: () => {
              setShowSettings(false);
              setScreenOpen(true);
              void startScreen();
            },
          },
          tv: {
            ready: Boolean(tvConfig?.host),
            detail: tvConfig?.host
              ? "Uses your paired TV. Keep JARVIS visible."
              : "Pair your TV before using playback gestures.",
            setupLabel: "Connect a TV",
            setup: () => {
              setShowSettings(false);
              setRemoteOpen(true);
            },
          },
        },
      }),
    [
      triggerListen,
      pttStart,
      finishListen,
      cancelListen,
      stopSpeech,
      runAction,
      gesturePcAction,
      sendMessage,
      status,
      anyTaskActive,
      screen,
      sendScreen,
      controlArmed,
      tvConfig,
      startScreen,
    ],
  );
  const gestures = useGestureModes({
    camera: nativeGestureCamera,
    enabled: IS_MOBILE && inTauri() && typeof sysInfo.needs_setup === "boolean",
    host: gestureHost,
    canListen: status === "idle" && !anyTaskActive,
    listening: status === "listening",
    blocked: Boolean(permissionRequest || phoneApproval || phoneChoice || clarifyRequest),
    latestReply: [...messages].reverse().find((m) => m.role === "jarvis")?.text || "",
  });

  const changeActivity = gestures.openActivity;
  const openHandsFree = useCallback(
    (mode) => {
      if (typeof mode === "string") changeActivity(mode);
      setChatOpen(false);
      setSkillsOpen(false);
      setShowSettings(false);
      setHandsFreeOpen(true);
    },
    [changeActivity],
  );

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState(null); // {text, id}: a brief confirmation pill
  const notify = useCallback((text) => setToast({ text, id: Date.now() }), []);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(t);
  }, [toast]);

  // ── The phone's pages ──
  // The menu's six places replace each other and leave the menu open under them, so Back
  // leads to it; every other page opens over the one that asked for it.
  const nav = useMemo(() => {
    const closePlaces = () => {
      setActivityOpen(false);
      setChatsOpen(false);
      setMemoryOpen(false);
      setAutomationsOpen(false);
      setRemoteOpen(false);
      setShowSettings(false);
      setChatOpen(false);
      setSkillsOpen(false);
      setCapsOpen(false);
      setPowerOpen(false);
      setCustomizeOpen(false);
      setArtifactsOpen(false);
      setDocsOpen(false);
      setHandsFreeOpen(false);
      setPaletteOpen(false);
    };
    const place = (open) => () => {
      closePlaces();
      open(true);
    };
    const home = () => {
      closePlaces();
      setMenuOpen(false);
    };
    return {
      home,
      menu: () => {
        void listMemory(); // for the line under Memory
        setMenuOpen(true);
      },
      today: place(setActivityOpen),
      chats: place(setChatsOpen),
      memory: place(setMemoryOpen),
      automations: place(setAutomationsOpen),
      devices: place(setRemoteOpen),
      settings: (page = null) => {
        closePlaces();
        openSettings(typeof page === "string" ? page : null);
      },
      conversation: () => setChatOpen(true),
      skills: () => setSkillsOpen(true),
      ideas: () => setCapsOpen(true),
      phone: () => setPowerOpen(true),
      artifacts: () => setArtifactsOpen(true),
      look: () => setCustomizeOpen(true),
      help: () => setDocsOpen(true),
      find: () => setPaletteOpen(true),
      handsFree: openHandsFree,
      /** Puts words in the home's bar, to send or change first. */
      say: (text) => {
        flushSync(() => {
          home();
          setWords((prev) => ({ text, n: (prev?.n ?? 0) + 1 }));
        });
        document.querySelector("form.ph-field input")?.focus();
      },
    };
  }, [openSettings, openHandsFree, listMemory]);
  // The bar of every page: the answer is on the home, so asking and talking lead there.
  const canListen = status === "idle";
  const pageBar = useMemo(
    () => ({
      ask: () => {
        flushSync(nav.home);
        // In the tap itself: Android only shows its keyboard then.
        document.querySelector("form.ph-field input")?.focus();
      },
      listen: () => {
        nav.home();
        if (canListen) triggerListen();
      },
    }),
    [nav, canListen, triggerListen],
  );

  // Effective HUD config: the base preset recolored by the user/JARVIS screen
  // settings. Memoized so it keeps a stable identity across the many re-renders
  // driven by the websocket hot path (telemetry ~1.5s, stream_delta many/sec) —
  // otherwise a fresh object every render cascades new props through the whole
  // HUD tree and defeats any child memoization.
  const hudConfig = useMemo(
    () => ({
      ...DEFAULT_DIRECTION,
      accent: screen?.accent || DEFAULT_DIRECTION.accent,
      accent2: screen?.accent2 || DEFAULT_DIRECTION.accent2,
      rgb: screen?.rgb || DEFAULT_DIRECTION.rgb,
    }),
    [screen?.accent, screen?.accent2, screen?.rgb],
  );

  // ── Publish the accent to :root so it drives the WHOLE app ──────────────────
  // The accent was only ever applied as an inline style on `.hud`, so it coloured
  // the HUD subtree and nothing else. Every modal is a sibling of `.hud`, not a
  // descendant — they read index.css's own `--accent`, a hardcoded cyan literal.
  // Picking "amber" recoloured the panels and left the entire chrome cyan.
  //
  // Setting the variables on documentElement makes one source of truth for both
  // trees: `.hud`'s inline style still wins inside the HUD (same value), and
  // everything else finally inherits. --border/--border-soft/--accent-dim are
  // derived from --accent in the stylesheet, so they follow without listing here.
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--ac", hudConfig.accent);
    root.setProperty("--ac2", hudConfig.accent2);
    root.setProperty("--accent", hudConfig.accent);
    root.setProperty("--accent-soft", hudConfig.accent2);
  }, [hudConfig.accent, hudConfig.accent2]);

  // Collapsible data panels — expanded by default; terminal starts collapsed.
  const [panels, setPanels] = useState({
    system: true,
    power: true,
    weather: true,
    network: true,
    agenda: true,
    terminal: false,
  });
  const togglePanel = useCallback(
    (key, val) => setPanels((p) => ({ ...p, [key]: val === undefined ? !p[key] : val })),
    [],
  );
  const setAllPanels = useCallback(
    (open) => setPanels((p) => Object.fromEntries(Object.keys(p).map((k) => [k, open]))),
    [],
  );

  // Mobile shell classes: safe-area viewport + scroll lock while overlays are open.
  useEffect(() => {
    if (!IS_MOBILE) return undefined;
    document.documentElement.classList.add("app-mobile");
    return () => document.documentElement.classList.remove("app-mobile");
  }, []);

  const hudOverlayOpen = chatOpen || skillsOpen || capsOpen || powerOpen || memoryOpen;

  // Memory view: pull a fresh snapshot on open, and again as the chat moves while
  // it's open (a spoken "remember…"/"forget…" changes what it shows).
  useEffect(() => {
    if (memoryOpen) listMemory?.();
  }, [memoryOpen, messages.length, listMemory]);
  useEffect(() => {
    if (!IS_MOBILE) return undefined;
    document.documentElement.classList.toggle("app-mobile--overlay-open", hudOverlayOpen);
    return () => document.documentElement.classList.remove("app-mobile--overlay-open");
  }, [hudOverlayOpen]);

  // Save the read-only-terminal directory allowlist (Skills panel + Settings).
  const saveDirs = useCallback((dirs) => sendConfig({ allowed_dirs: dirs }), [sendConfig]);

  // ── Global Ctrl+Space (registered in Rust) → push-to-talk ───────────────────
  // Hold to talk: pressing emits "ptt-start" (begin recording, ignore silence),
  // releasing emits "ptt-stop" (finish + transcribe what was said). Works even
  // when JARVIS is in the background. "trigger-listen" is kept as a back-compat
  // single-shot (tap-to-listen) in case an older binary emits it.
  useEffect(() => {
    const unlisteners = [];
    let disposed = false;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        unlisteners.push(await listen("ptt-start", () => pttStart()));
        unlisteners.push(await listen("ptt-stop", () => finishListen()));
        unlisteners.push(await listen("trigger-listen", () => triggerListen()));
        if (disposed) unlisteners.forEach((u) => u && u());
      } catch {
        /* browser dev preview — no Tauri runtime */
      }
    })();
    return () => {
      disposed = true;
      unlisteners.forEach((u) => u && u());
    };
  }, [pttStart, finishListen, triggerListen]);

  // ── Bring JARVIS to the front when it needs your approval ───────────────────
  // FALLBACK only: the floating overlay pill now shows the Approve/Deny card
  // wherever the user is, so the main window doesn't need to steal focus. Only
  // when the overlay is disabled in Settings do we surface this window instead
  // (otherwise the prompt would sit unseen behind other apps).
  useEffect(() => {
    if (IS_MOBILE) return; // one Activity on a phone — the dialog shows in-app
    if (!permissionRequest) return;
    if (overlay?.enabled !== false) return; // overlay pill is handling it
    (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        await win.show();
        await win.unminimize();
        await win.setFocus();
      } catch {
        /* browser dev preview — no Tauri runtime */
      }
    })();
  }, [permissionRequest, overlay?.enabled]);

  // ── Browser companion panel (right rail beside Playwright Chromium) ─────────
  // Desktop-only: it positions a secondary Tauri window that doesn't exist on a
  // phone (one Activity), so skip the sync on mobile (it would call Tauri invoke
  // on a non-existent window and throw).
  const browserPanelOpen =
    !!browserState.open ||
    (agentTasks || []).some((t) => t.kind === "browser" && t.status === "running");
  useEffect(() => {
    if (IS_MOBILE) return;
    syncBrowserPanel(browserPanelOpen, wsSend);
  }, [browserPanelOpen, wsSend]);

  // ── "JARVIS CONTROLLING" overlay (shown during desktop computer control) ────
  // Driven from the main window (a hidden window can't reliably show itself).
  // Desktop-only secondary window — skip on mobile.
  const controlOverlayActive =
    !!controlState.armed ||
    (agentTasks || []).some((t) => t.kind === "computer" && t.status === "running");
  useEffect(() => {
    if (IS_MOBILE) return;
    syncControlOverlay(controlOverlayActive);
  }, [controlOverlayActive]);

  // ── JARVIS controlling its own interface (ui_action events) ────────────────
  useEffect(() => {
    if (!uiCommand) return;
    const cmd = uiCommand.cmd;
    /* eslint-disable react-hooks/set-state-in-effect -- uiCommand is an EVENT that two
       transports (useBrain on the phone, useWebSocket on desktop) deliver as state, and
       some branches have side effects (listen, stop speech), so it can't be applied
       during render. The real fix is a subscriber callback through both hooks. */
    // Generic expand_/collapse_/toggle_<section>
    const m = /^(expand|collapse|toggle)_(.+)$/.exec(cmd || "");
    if (m) {
      // "minimize/expand ALL the panels" — apply the verb to every panel at once.
      if (m[2] === "all") {
        setPanels((p) =>
          Object.fromEntries(
            Object.keys(p).map((k) => [k, m[1] === "toggle" ? !p[k] : m[1] === "expand"]),
          ),
        );
        return;
      }
      const key = SECTION_KEY[m[2]] || m[2];
      if (m[1] === "expand") togglePanel(key, true);
      else if (m[1] === "collapse") togglePanel(key, false);
      else togglePanel(key);
      // terminal lives in a rail too — toggling its panel is enough
      return;
    }
    switch (cmd) {
      case "open_chat":
      case "open_conversation":
      case "conversation":
        setChatOpen(true);
        break;
      case "close_chat":
        setChatOpen(false);
        break;
      case "open_settings":
      case "settings":
        openSettings();
        break;
      case "close_settings":
        setShowSettings(false);
        break;
      case "open_skills":
      case "skills":
        setSkillsOpen(true);
        break;
      case "close_skills":
        setSkillsOpen(false);
        break;
      case "open_capabilities":
      case "capabilities":
        setCapsOpen(true);
        break;
      case "close_capabilities":
        setCapsOpen(false);
        break;
      case "open_power":
      case "power_menu":
        setPowerOpen(true);
        break;
      case "close_power":
        setPowerOpen(false);
        break;
      case "open_memory":
      case "memory":
        setMemoryOpen(true);
        break;
      case "close_memory":
        setMemoryOpen(false);
        break;
      case "open_terminal":
      case "terminal":
        togglePanel("terminal", true);
        break;
      case "close_terminal":
        togglePanel("terminal", false);
        break;
      case "open_activity":
      case "activity":
        setActivityOpen(true);
        break;
      case "close_activity":
        setActivityOpen(false);
        break;
      case "open_customize":
      case "customize":
        setCustomizeOpen(true);
        break;
      case "close_customize":
        setCustomizeOpen(false);
        break;
      case "open_remote":
      case "remote":
        setRemoteOpen(true);
        break;
      case "close_remote":
        setRemoteOpen(false);
        break;
      case "listen":
      case "mic":
        triggerListen();
        break;
      case "stop_speaking":
      case "stop":
        stopSpeech();
        break;
      case "mute":
        setMute(true);
        break;
      case "unmute":
        setMute(false);
        break;
      case "conversation_mode_on":
        setConversationModeOn(true);
        break;
      case "conversation_mode_off":
        setConversationModeOn(false);
        break;
      case "clear_chat":
      case "new_conversation":
      case "reset":
        resetConversation();
        break;
      default:
        break;
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [uiCommand?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Send a message as if typed in chat, and show the chat so the reply is seen.
  const askInChat = useCallback(
    (text) => {
      if (IS_MOBILE)
        nav.home(); // the answer comes there
      else setChatOpen(true);
      sendMessage(text);
    },
    [sendMessage, nav],
  );
  // The button under a failed request's reply (components/chatFix.js): the one fix.
  const onChatFix = useCallback(
    (card) => {
      if (card.fix === "keys") openSettings("keys");
      else if (card.fix === "routing") openSettings("routing");
      else if (card.fix === "tasks") setActivityOpen(true);
      else if (card.fix === "retry" && card.retry?.text)
        void sendMessage(card.retry.text, card.retry.display);
    },
    [openSettings, sendMessage],
  );
  const toggleAgents = useCallback(() => {
    sendConfig({ agent_mode: !sysInfo.agent_mode });
    notify(sysInfo.agent_mode ? "Simple mode" : "Agent mode: specialists on each request");
  }, [sysInfo.agent_mode, sendConfig, notify]);
  const pcPaired = Boolean(pcConfig?.host);

  // ── Command palette entries (the desktop's Ctrl+K list, with the phone's menus) ──
  // Built only while it's open, so routines added by voice show up the next time.
  const paletteCommands = useMemo(() => {
    if (!paletteOpen) return [];
    const cmd = (id, group, label, icon, run, extra = {}) => ({
      id,
      group,
      label,
      icon,
      run,
      ...extra,
    });
    return [
      cmd("chat", "Menus", "Open conversation", "chat", () => setChatOpen(true), {
        keywords: "chat talk messages log",
      }),
      cmd(
        "new-chat",
        "Menus",
        "New conversation",
        "plus",
        () => {
          newConversation();
          setChatOpen(true);
        },
        { keywords: "chat reset clear fresh" },
      ),
      cmd("memory", "Menus", "Memory — what JARVIS knows", "memory", () => setMemoryOpen(true), {
        keywords: "facts playbooks remember forget saved chats",
      }),
      cmd("skills", "Menus", "Skills", "skills", () => setSkillsOpen(true), {
        keywords: "qr clipboard tools",
      }),
      cmd("caps", "Menus", "What can JARVIS do?", "caps", () => setCapsOpen(true), {
        keywords: "capabilities ideas help features examples",
      }),
      cmd("docs", "Menus", "JARVIS Docs — how to use it", "help", () => setDocsOpen(true), {
        keywords: "help guide manual documentation how to faq troubleshooting",
      }),
      cmd("activity", "Menus", "Tasks", "activity", () => setActivityOpen(true), {
        keywords: "agent activity autopilot steps running",
        state: anyTaskActive ? "Running" : null,
      }),
      cmd(
        "power",
        "Menus",
        IS_MOBILE ? "Device — Wi-Fi, sound, battery" : "Power options",
        "power",
        () => setPowerOpen(true),
        { keywords: "wifi bluetooth battery mute app control shutdown restart lock" },
      ),
      ...(IS_MOBILE
        ? [
            cmd("remote", "Menus", "Your PC and TV", "monitor", () => setRemoteOpen(true), {
              keywords: "pair pc windows tv remote screen",
              state: pcState === "online" ? "Online" : null,
            }),
          ]
        : []),
      cmd(
        "customize",
        "Menus",
        "Customize the home screen",
        "palette",
        () => setCustomizeOpen(true),
        {
          keywords:
            "theme preset colour color accent font glow corners background picture image layout cards iron man",
        },
      ),
      cmd("hands-free", "Panels", "Activities", "skills", () => openHandsFree(), {
        keywords: "read reader reading steps recipe instructions music gestures practice",
      }),
      cmd("settings", "Menus", "Settings", "settings", () => openSettings()),
      cmd(
        "agent-mode",
        "Assistant",
        sysInfo.agent_mode ? "Switch to simple mode" : "Switch to agent mode",
        "route",
        toggleAgents,
        {
          keywords: "agents agent mode simple coordinator specialist",
          state: sysInfo.agent_mode ? "Agents" : null,
        },
      ),
      ...agentsFor(pcPaired).map((a) =>
        cmd(
          `agent-${a.id}`,
          "Assistant",
          a.id === "auto" ? "Agents: let JARVIS pick (Auto)" : `Agents: use the ${a.name} agent`,
          "route",
          () => {
            pickAgent(a.id);
            notify(
              a.id === "auto"
                ? "Auto: JARVIS picks the agents"
                : `${agentById(a.id).name} agent: your requests go to it`,
            );
          },
          {
            keywords: `agent ${a.name} @${a.handle} ${a.hint}`,
            state: sysInfo.agent_mode && (activeAgent || "auto") === a.id ? "On" : null,
          },
        ),
      ),
      cmd("listen", "Voice", "Start listening", "mic", triggerListen, {
        keywords: "talk speak microphone",
      }),
      cmd("stop", "Voice", "Stop speaking", "stop", stopSpeech, {
        keywords: "silence quiet interrupt",
      }),
      cmd(
        "mute",
        "Voice",
        muted ? "Unmute JARVIS" : "Mute JARVIS (text only)",
        muted ? "volume" : "mute",
        () => setMute(!muted),
        { keywords: "sound silence voice", state: muted ? "Muted" : null },
      ),
      cmd(
        "conv-mode",
        "Voice",
        conversationMode ? "Turn off conversation mode" : "Turn on conversation mode",
        "talk",
        () => setConversationModeOn(!conversationMode),
        { keywords: "natural brief chatty", state: conversationMode ? "On" : null },
      ),
      cmd("expand-all", "Home screen", "Expand all cards", "chevDown", () => setAllPanels(true), {
        keywords: "open show panels",
      }),
      cmd(
        "collapse-all",
        "Home screen",
        "Collapse all cards",
        "chevUp",
        () => setAllPanels(false),
        {
          keywords: "minimize hide close panels",
        },
      ),
      cmd(
        "terminal",
        "Home screen",
        panels.terminal ? "Collapse the action log" : "Expand the action log",
        "terminal",
        () => togglePanel("terminal"),
        { keywords: "command log terminal" },
      ),
      ...(IS_MOBILE
        ? listRoutines().map((r) =>
            cmd(
              `routine-${r.name}`,
              "Routines",
              `Run routine: ${r.name}`,
              "play",
              async () => {
                const res = await runAction({ type: "routine", do: "run", name: r.name });
                if (res?.ok)
                  sendMessage(res.summary, `Run ${r.name}`, undefined, false, {
                    routine: r.name,
                  });
              },
              { keywords: `routine ${r.time || ""}` },
            ),
          )
        : []),
      ...SETTINGS_PAGES.map(([id, label, icon, words]) =>
        cmd(`settings-${id}`, "Settings", `Settings: ${label}`, icon, () => openSettings(id), {
          keywords: `preferences configure ${words}`,
        }),
      ),
    ];
  }, [
    paletteOpen,
    anyTaskActive,
    pcState,
    sysInfo.agent_mode,
    toggleAgents,
    pcPaired,
    activeAgent,
    pickAgent,
    notify,
    triggerListen,
    stopSpeech,
    muted,
    setMute,
    conversationMode,
    setConversationModeOn,
    setAllPanels,
    panels.terminal,
    togglePanel,
    runAction,
    sendMessage,
    newConversation,
    openSettings,
    openHandsFree,
  ]);

  // Quick controls, in the home screen's header (the desktop's three groups).
  const appUpdater = useAppUpdate({
    enabled: IS_MOBILE && inTauri(),
    channel: sysInfo.update_channel === "beta" ? "beta" : "stable",
    blocked: Boolean(
      status !== "idle" ||
      anyTaskActive ||
      phoneTaskActive ||
      permissionRequest ||
      phoneApproval ||
      phoneChoice ||
      clarifyRequest ||
      pcPasskeyRequest ||
      showQuickStart ||
      showSettings ||
      paletteOpen ||
      customizeOpen ||
      remoteOpen ||
      screenOpen ||
      handsFreeOpen ||
      (!exploring && (!isConnected || sysInfo.needs_setup)),
    ),
  });
  // Unread (the ☰ dot) = a turn ran while JARVIS wasn't on screen (a wake word with the app
  // in the background) and its reply is in. One asked from home is answered in place there,
  // so it isn't news. Keyed on the turn, not the message count: the restored conversation
  // and the launch greeting both arrive after mount.
  const [missed, setMissed] = useState(false);
  if (chatOpen && missed) setMissed(false);
  if (
    !chatOpen &&
    !missed &&
    document.visibilityState === "hidden" &&
    (status === "thinking" || status === "working")
  )
    setMissed(true);
  const unread =
    missed && status !== "thinking" && messages[messages.length - 1]?.role === "jarvis";

  // On the phone home the bar at the bottom has Stop; the banner is for every other screen.
  const homeCovered =
    chatOpen ||
    showSettings ||
    memoryOpen ||
    artifactsOpen ||
    docsOpen ||
    skillsOpen ||
    capsOpen ||
    powerOpen ||
    customizeOpen ||
    activityOpen ||
    remoteOpen ||
    screenOpen ||
    handsFreeOpen ||
    menuOpen ||
    chatsOpen ||
    automationsOpen ||
    paletteOpen;
  const setupShowing = !showQuickStart && isConnected && sysInfo.needs_setup && !exploring;

  const toolbar = IS_MOBILE ? (
    <MobileQuickControls
      unread={unread}
      muted={muted}
      menuOpen={menuOpen}
      onMenu={nav.menu}
      onMute={() => setMute(!muted)}
    />
  ) : (
    <div className="tb" role="toolbar" aria-label="Quick controls">
      <div className="tb-group" role="group" aria-label="Voice">
        {/* Tap-to-cut: the phone has the STOP pill and the orb for this. */}
        {status === "speaking" && !IS_MOBILE && (
          <button
            className="hud-fixed-btn hud-fixed-btn--silence"
            aria-label="Stop speaking now"
            title="Stop speaking now"
            onClick={stopSpeech}
          >
            <Icon name="stop" />
          </button>
        )}
        {/* Persistent mute toggle: keeps speech off (text still shows) until untoggled */}
        <button
          className={`hud-fixed-btn ${muted ? "hud-fixed-btn--muted" : ""}`}
          aria-label={muted ? "Unmute JARVIS" : "Mute JARVIS (text only)"}
          title={muted ? "Muted: replies show as text. Tap to unmute" : "Mute JARVIS (text only)"}
          aria-pressed={muted}
          onClick={() => setMute(!muted)}
        >
          <Icon name={muted ? "mute" : "volume"} />
        </button>
        {/* Conversation mode: the phone has it in the chat header. */}
        {!IS_MOBILE && (
          <button
            className={`hud-fixed-btn ${conversationMode ? "hud-fixed-btn--listening" : ""}`}
            aria-label="Conversation mode"
            title={
              conversationMode
                ? "Conversation mode is on"
                : "Conversation mode: short, natural replies"
            }
            aria-pressed={conversationMode}
            onClick={() => setConversationModeOn(!conversationMode)}
          >
            <Icon name="talk" />
          </button>
        )}
      </div>
      <div className="tb-group" role="group" aria-label="Tasks and your PC">
        {/* JARVIS's own web browser: open / close */}
        {browserState.available && (
          <button
            className={`hud-fixed-btn ${browserState.open ? "hud-fixed-btn--armed" : ""}`}
            aria-label="JARVIS's web browser"
            title={
              browserState.open
                ? "JARVIS's browser is open — tap to close it"
                : "Open JARVIS's web browser"
            }
            aria-pressed={browserState.open}
            onClick={() => setBrowserOpen(!browserState.open)}
          >
            <Icon name="globe" />
          </button>
        )}
        <button
          className={`hud-fixed-btn ${anyTaskActive ? "hud-fixed-btn--busy" : ""}`}
          aria-label={anyTaskActive ? "Tasks, one running" : "Tasks"}
          title={
            anyTaskActive ? "A task is running — see its steps" : "Tasks: steps and screenshots"
          }
          aria-pressed={activityOpen}
          onClick={() => setActivityOpen(true)}
        >
          <Icon name="activity" />
        </button>
        {/* ANDROID FORK: pair + drive the user's Windows PC and TV from the phone */}
        {IS_MOBILE && (
          <button
            className={`hud-fixed-btn ${pcState === "online" ? "hud-fixed-btn--armed" : ""}`}
            aria-label="Your PC and TV"
            title={
              pcState === "online"
                ? "Remote PC online (tap to manage)"
                : pcConfig
                  ? `Remote PC ${pcState}`
                  : "Pair a Windows PC or set up your TV"
            }
            aria-pressed={remoteOpen}
            onClick={() => setRemoteOpen(true)}
          >
            <Icon name="monitor" />
          </button>
        )}
      </div>
      <div className="tb-group" role="group" aria-label="App">
        <button
          className="hud-fixed-btn"
          aria-label="Command palette"
          title="Search menus, settings and actions"
          onClick={() => setPaletteOpen(true)}
        >
          <Icon name="search" />
        </button>
        <button
          className="hud-fixed-btn"
          aria-label="Customize the home screen"
          title="Customize the home screen"
          onClick={() => setCustomizeOpen(true)}
        >
          <Icon name="palette" />
        </button>
        <button
          className="hud-fixed-btn"
          aria-label="Settings"
          title="Settings"
          onClick={() => openSettings()}
        >
          <Icon name="settings" />
        </button>
        <button
          className="hud-fixed-btn"
          aria-label={IS_MOBILE ? "Device" : "Power options"}
          title={
            IS_MOBILE
              ? "Device: Wi-Fi, sound, battery, app control"
              : "Power: lock, sleep, restart…"
          }
          onClick={() => setPowerOpen(true)}
        >
          <Icon name="power" />
        </button>
      </div>
    </div>
  );

  const stopFromHome = () => {
    // A phone task can run with the chat idle: the home's Stop shows for it too.
    if (IS_MOBILE && (status === "thinking" || status === "working" || anyTaskActive))
      stopAllTasks?.();
    else stopSpeech();
  };
  const phonePages = (hud) => (
    <PhonePages
      hud={hud}
      nav={nav}
      shown={{
        menu: menuOpen,
        today: activityOpen,
        chats: chatsOpen,
        memory: memoryOpen,
        automations: automationsOpen,
        devices: remoteOpen,
        conversation: chatOpen,
        skills: skillsOpen,
        ideas: capsOpen,
        phone: powerOpen,
      }}
      close={{
        menu: () => setMenuOpen(false),
        today: () => setActivityOpen(false),
        chats: () => setChatsOpen(false),
        memory: () => setMemoryOpen(false),
        automations: () => setAutomationsOpen(false),
        devices: () => setRemoteOpen(false),
        conversation: () => setChatOpen(false),
        skills: () => setSkillsOpen(false),
        ideas: () => setCapsOpen(false),
        phone: () => setPowerOpen(false),
      }}
      app={{
        status,
        muted,
        sysInfo,
        runAction,
        notify,
        onSend: sendMessage,
        pcConfig,
        pcState,
        tvConfig,
        pcPaired,
        schedule,
        memory,
        onRemember: rememberFact,
        onForget: forgetMemory,
        onMemoryChanged: listMemory,
        tasks: unifiedTasks,
        timings: turnTimings,
        taskActions: {
          onClear: clearAgentTasks,
          onStopTask: stopTask,
          onStopAll: stopAllTasks,
          onCheckWorkflow: checkWorkflowTask,
          onResumeWorkflow: resumeWorkflowTask,
        },
        chat: {
          status,
          messages,
          conversations,
          runAction,
          onNotify: notify,
          onSend: sendMessage,
          onWarm: warmUp,
          onStop: stopFromHome,
          onStopTask: stopTask,
          onUpload: sendUpload,
          onListen: triggerListen,
          onNewChat: newConversation,
          onOpenConversation: openConversation,
          onDeleteConversation: deleteConversation,
          onRefreshConversations: listConversations,
          onClearConversations: clearConversations,
          providerRequired: Boolean(sysInfo.needs_setup),
          conversationMode,
          onConversationMode: setConversationModeOn,
          agentMode: Boolean(sysInfo.agent_mode),
          activeAgent,
          onPickAgent: pickAgent,
          onToggleAgents: toggleAgents,
          pcPaired,
          wakeOn: wakeActive(sysInfo),
        },
        remote: {
          pcConfig,
          pcState,
          onPair: pairPC,
          onUnpair: unpairPC,
          taskBusy: ["thinking", "working", "listening", "speaking"].includes(status),
          onSendTask: (task) => {
            nav.home();
            void sendMessage(task, undefined, undefined, true);
          },
          onViewScreen: () => {
            setRemoteOpen(false);
            setScreenOpen(true);
            void startScreen();
          },
          tvConfig,
          onTvPair: pairTV,
          onTvUnpair: unpairTV,
          cast: { castConfig, castFound, castScanning, findCast, pickCast, forgetCast, runAction },
        },
      }}
    />
  );

  return (
    <PageBarContext.Provider value={pageBar}>
      <ChatFixContext.Provider value={onChatFix}>
        <div className="app-full">
          <GestureWorkspace
            controls={gestures}
            open={handsFreeOpen}
            onClose={closeHandsFree}
            onOpen={openHandsFree}
            routines={
              IS_MOBILE ? listRoutines() : Array.isArray(memory?.routines) ? memory.routines : []
            }
          />
          <div className="app-shell">
            <JarvisHUD
              config={hudConfig}
              toolbar={toolbar}
              onOpenHandsFree={openHandsFree}
              screen={screen}
              status={status}
              activeTask={unifiedTasks.find((t) => ACTIVE_TASK_STATES.has(t.status))}
              telemetry={telemetry}
              weather={weather}
              netInfo={netInfo}
              schedule={schedule}
              messages={messages}
              commands={commands}
              onClearCommands={clearCommands}
              recordings={recordings}
              allowedDirs={sysInfo.allowed_dirs || []}
              panels={panels}
              onTogglePanel={togglePanel}
              chatOpen={chatOpen && !showSettings}
              setChatOpen={setChatOpen}
              skillsOpen={skillsOpen}
              setSkillsOpen={setSkillsOpen}
              capsOpen={capsOpen}
              setCapsOpen={setCapsOpen}
              powerOpen={powerOpen}
              setPowerOpen={setPowerOpen}
              memoryOpen={memoryOpen}
              setMemoryOpen={setMemoryOpen}
              memory={memory}
              onRemember={rememberFact}
              onForget={forgetMemory}
              onMemoryChanged={listMemory}
              onSend={sendMessage}
              onWarm={warmUp}
              onStop={stopFromHome}
              onOpenTasks={() => setActivityOpen(true)}
              onStopTask={stopTask}
              onReset={resetConversation}
              onUpload={sendUpload}
              onNotify={notify}
              runAction={runAction}
              onSaveDirs={saveDirs}
              conversations={conversations}
              onNewChat={newConversation}
              onOpenConversation={openConversation}
              onDeleteConversation={deleteConversation}
              onRefreshConversations={listConversations}
              onClearConversations={clearConversations}
              sysInfo={sysInfo}
              appControlOn={appControlOn}
              cameraOn={gestures.status.running}
              phoneTaskActive={phoneTaskActive}
              modelsRestMs={modelsRestMs}
              pcConfig={pcConfig}
              pcState={pcState}
              tvConfig={tvConfig || (castConfig ? { model: castConfig.name } : null)}
              onOpenSettings={openSettings}
              onOpenRemote={openRemote}
              onListen={triggerListen}
              onCancelListen={cancelListen}
              wakeRecording={wakeRecording}
              conversationMode={conversationMode}
              onConversationMode={setConversationModeOn}
              searchNext={searchNext}
              onSearchNext={setSearchNext}
              activeAgent={activeAgent}
              onPickAgent={pickAgent}
              onToggleAgents={toggleAgents}
              covered={homeCovered || setupShowing || Boolean(assistCompact)}
              onOpenChats={nav.chats}
              onOpenRoutines={nav.automations}
              feedShown={menuOpen || activityOpen}
              prefill={words}
              pages={phonePages}
            />
          </div>

          {(browserState.open || controlState.armed || (!isConnected && !exploring)) &&
            !IS_MOBILE && (
              <div className="hud-top-stack" role="status">
                {controlState.armed && (
                  <div className="hud-armed-banner hud-armed-banner--control">
                    <span className="hud-armed-dot" />
                    <span>⌨ JARVIS IS CONTROLLING YOUR MOUSE &amp; KEYBOARD</span>
                    <button
                      className="hud-armed-disarm hud-armed-disarm--stop"
                      onClick={stopControl}
                    >
                      STOP
                    </button>
                  </div>
                )}
                {browserState.open && (
                  <div className="hud-armed-banner">
                    <span className="hud-armed-dot" />
                    <span>
                      BROWSER · {browserState.title || browserState.url || "ready"} · panel on the
                      right
                    </span>
                    <button className="hud-armed-disarm" onClick={() => setBrowserOpen(false)}>
                      CLOSE
                    </button>
                  </div>
                )}
                {!isConnected && !exploring && (
                  <div className="hud-offline">
                    ⚠ CORE OFFLINE — start <code>python main.py</code> in{" "}
                    <code>jarvis-studio-backend/</code>
                  </div>
                )}
              </div>
            )}

          {/* JARVIS is actively driving the phone's own screen (phone_task) — the
          desktop has an always-visible "controlling" overlay + STOP for this;
          the phone had neither, so a runaway/undesired task had no interrupt.
          Stays up through `status === "speaking"` too, not just the task's own
          running flag — JARVIS keeps talking (reading out what it did) after the
          task itself finishes, and the STOP control disappearing mid-sentence
          left no way to cut that off. */}
          {/* Not over the Send/Cancel prompt: its Cancel already stops it (2026-11-29). */}
          {IS_MOBILE &&
            (anyTaskActive || status === "speaking") &&
            !phoneApproval &&
            homeCovered && (
              <div className="phone-control-banner">
                <span className="pcb-label">
                  <Icon name={anyTaskActive ? taskBanner[0] : "volume"} size={15} />
                  {anyTaskActive ? taskBanner[1] : "Speaking"}
                </span>
                <button
                  className="pcb-stop"
                  onClick={() => {
                    if (stopAllTasks) stopAllTasks();
                    else stopPhoneTask();
                    stopSpeech();
                  }}
                  aria-label="Stop"
                >
                  STOP
                </button>
              </div>
            )}

          {/* Dependency / runtime warnings from the backend */}
          {warnings.length > 0 && (
            <div className="hud-warns" role="status">
              {warnings.slice(-MAX_VISIBLE_WARNINGS).map((w) => (
                <div key={w.id} className="hud-warn">
                  <span>
                    <Icon name="alert" size={15} /> {w.text}
                    {w.count > 1 && <span className="hud-warn-count"> ×{w.count}</span>}
                  </span>
                  {w.action && (
                    <button className="hud-warn-act" onClick={w.action.run}>
                      {w.action.label}
                    </button>
                  )}
                  <button
                    className="hud-warn-x"
                    aria-label="Dismiss"
                    onClick={() => dismissWarning(w.id)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <ArtifactsPage open={artifactsOpen} onClose={() => setArtifactsOpen(false)} />
          <JarvisDocs
            open={docsOpen}
            onClose={() => setDocsOpen(false)}
            onTry={(text) => void sendMessage(text)}
          />

          {showSettings && (
            <Settings
              updater={appUpdater}
              initialPage={settingsPage}
              gestureControls={gestures}
              onOpenHandsFree={openHandsFree}
              sysInfo={sysInfo}
              pcState={pcState}
              pcVersion={sysInfo.pc_version}
              pcTools={pcTools}
              deviceLink={deviceLink}
              mcp={mcp}
              tasks={unifiedTasks}
              onPair={() => {
                setShowSettings(false);
                setRemoteOpen(true);
              }}
              onClose={() => setShowSettings(false)}
              onSave={(cfg) => sendConfig(cfg)}
              onSetLocation={sendManualLocation}
              onRefreshModels={refreshModels}
              onRerankModels={rerankModels}
              onRepairSetup={repairSetup}
              onSelfTest={selfTest}
              onOpenCustomize={() => {
                setShowSettings(false);
                setCustomizeOpen(true);
              }}
            />
          )}

          {paletteOpen && (
            <CommandPalette
              commands={paletteCommands}
              onClose={() => setPaletteOpen(false)}
              onAsk={askInChat}
            />
          )}

          {appUpdater.show && (
            <UpdateDialog key={appUpdater.state.release?.id || "check"} updater={appUpdater} />
          )}

          {toast && (
            <div key={toast.id} className="hud-toast" role="status">
              {toast.text}
            </div>
          )}

          {customizeOpen && (
            <Customize
              screen={screen}
              onClose={() => setCustomizeOpen(false)}
              onPatch={(patch) => sendScreen(patch)}
              onReplayIntro={() => {
                setCustomizeOpen(false);
                quickStart.replay();
              }}
            />
          )}

          {activityOpen && !IS_MOBILE && (
            <AgentActivity
              tasks={unifiedTasks}
              timings={turnTimings}
              onClose={() => setActivityOpen(false)}
              onClear={clearAgentTasks}
              onStopTask={stopTask}
              onStopAll={stopAllTasks}
              onCheckWorkflow={checkWorkflowTask}
              onResumeWorkflow={resumeWorkflowTask}
              onReview={() => {
                setActivityOpen(false);
                setChatOpen(true);
              }}
            />
          )}

          {screenOpen && IS_MOBILE && (
            <RemoteDesktop
              hostLabel={pcConfig ? `${pcConfig.host}:${pcConfig.port || 8765}` : ""}
              screenState={screenState}
              screenDetail={screenDetail}
              screenStream={screenStream}
              controlArmed={controlArmed}
              controlSecondsLeft={controlSecondsLeft}
              onArm={armControl}
              onDisarm={disarmControl}
              onInput={sendRemoteInput}
              onStop={stopControl}
              onClose={() => {
                void stopScreen();
                setScreenOpen(false);
              }}
              hudStatus={status}
              onSendMessage={sendMessage}
              onTriggerListen={triggerListen}
              onCommandMode={setPcCommandMode}
            />
          )}

          {/* Booting: shown until the backend WebSocket connects (frozen backend start
          + first-run download). Client-side only, so it shows even if the backend
          is slow or failed to start. */}
          {!showQuickStart && (
            <BootOverlay
              localAssistant={IS_MOBILE}
              connected={(isConnected && typeof sysInfo.needs_setup === "boolean") || exploring}
              linked={isConnected}
              configured={typeof sysInfo.needs_setup === "boolean"}
              onContinue={exploreLocal}
            />
          )}

          {showQuickStart && <QuickStart onFinish={quickStart.finish} />}

          {/* First-run setup: API keys. On a phone there's no Windows storage folder to
          pick, so use the slim mobile key-entry; on desktop, the full Onboarding. */}
          {setupShowing &&
            (IS_MOBILE ? (
              <MobileOnboarding onExplore={exploreLocal} onSave={sendConfig} />
            ) : (
              <Onboarding
                onExplore={exploreLocal}
                sysInfo={sysInfo}
                onSave={(cfg) => sendConfig(cfg)}
              />
            ))}

          {/* First-run asset download (Chromium / Whisper / Piper) — desktop only;
          a phone bundles no such runtime assets. */}
          {!IS_MOBILE && isConnected && !sysInfo.needs_setup && (
            <SetupProgress progress={setupProgress} onRepair={repairSetup} />
          )}
        </div>

        {assistCompact && (
          <AssistSheet
            status={status}
            messages={messages}
            warnings={warnings}
            prompt={Boolean(
              phoneApproval ||
              phoneChoice ||
              clarifyRequest ||
              permissionRequest ||
              pcPasskeyRequest,
            )}
            onListen={triggerListen}
            onStop={() =>
              status === "thinking" || status === "working" ? stopAllTasks?.() : stopSpeech()
            }
            onClose={leaveAssist}
          />
        )}

        {/* ── Approve/Deny gate for dangerous actions ── */}
        {IS_MOBILE && pcPasskeyRequest && (
          <TaskPasskeyPrompt request={pcPasskeyRequest} onRespond={respondPcPasskey} />
        )}
        {permissionRequest && (
          <div className="perm-overlay">
            <div className="perm-dialog" role="alertdialog" aria-label="Permission required">
              <div className="perm-icon">
                <Icon name="alert" size={26} />
              </div>
              <div className="perm-kicker">Needs your approval</div>
              <div className="perm-desc">
                JARVIS wants to <strong>{permissionRequest.description}</strong>.
              </div>
              {/* The v2 protocol accepts an exact signed approval from the task's
                own source device (aura main.py handle_task_approval), verified
                per-message and gated behind a fresh fingerprint in
                useBrain.respondPermission — so the submitting phone approves
                here. (The old "approve on your PC" notice predated that handler
                and left every consequential remote task stranded: the PC never
                shows a prompt for phone-submitted tasks.) */}
              {
                <>
                  <div className="perm-sub">This action needs your explicit approval.</div>
                  <div className="perm-actions">
                    <button
                      className="perm-deny"
                      onClick={() => respondPermission(permissionRequest.id, false)}
                    >
                      Deny
                    </button>
                    <button
                      className="perm-approve"
                      onClick={() => respondPermission(permissionRequest.id, true)}
                    >
                      Approve
                    </button>
                  </div>
                </>
              }
            </div>
          </div>
        )}

        {/* ── On-phone operator: approve one consequential (R2/R3) action ──
          The operator refuses to send/share/pay/delete or to tap raw coordinates
          without an explicit decision. Until this existed it had nothing to ask,
          so every such action was auto-denied and the task stalled. */}
        {/* A message or call the user just asked for: say who (and the exact words) and ask
          once. Everything else keeps the full prompt below. */}
        {/* A cross-device act (devices-v1): what will happen on which device, asked once.
          Its Allow / Cancel notification asks the same; first answer wins. */}
        {phoneApproval && String(phoneApproval.action || "").startsWith("device:") ? (
          <div className="perm-overlay">
            <div className="perm-dialog" role="alertdialog" aria-label="Confirm on another device">
              <div className="perm-icon">
                <Icon name="alert" size={26} />
              </div>
              <div className="perm-kicker">On {phoneApproval.target}</div>
              <div className="perm-desc">
                JARVIS wants to <strong>{phoneApproval.reason}</strong>.
              </div>
              {phoneApproval.text && <div className="perm-quote">{phoneApproval.text}</div>}
              <div className="perm-actions">
                <button className="perm-deny" onClick={() => resolvePhoneApproval("deny")}>
                  Cancel
                </button>
                <button className="perm-approve" onClick={() => resolvePhoneApproval("allow")}>
                  Allow
                </button>
              </div>
            </div>
          </div>
        ) : phoneApproval &&
          phoneApproval.risk === "R2" &&
          ["message", "call"].includes(phoneApproval.action) ? (
          <div className="perm-overlay">
            <div
              className="perm-dialog"
              role="alertdialog"
              aria-label={phoneApproval.action === "call" ? "Confirm call" : "Confirm message"}
            >
              <div className="perm-icon">
                <Icon name={phoneApproval.action === "call" ? "phone" : "message"} size={26} />
              </div>
              <div className="perm-desc">
                {phoneApproval.action === "message"
                  ? "Send to "
                  : phoneApproval.reason.startsWith("video")
                    ? "Video call "
                    : "Call "}
                <strong>{phoneApproval.target}</strong>?
              </div>
              {phoneApproval.usual && (
                <div className="perm-sub">
                  As before for “{phoneApproval.usual}”. Cancel if you meant someone else.
                </div>
              )}
              {phoneApproval.file && <div className="perm-quote">📎 {phoneApproval.file}</div>}
              <PhoneMessageWords
                key={phoneApproval.decisionId ?? phoneApproval.target}
                text={phoneApproval.text}
                editable={phoneApproval.editable}
                onEdit={editPhoneApproval}
                onEditingChange={onEditingWords}
              />
              <div className="perm-actions">
                <button className="perm-deny" onClick={() => resolvePhoneApproval("deny")}>
                  Cancel
                </button>
                <button
                  className="perm-approve"
                  disabled={editingWords}
                  onClick={() => resolvePhoneApproval("allow")}
                >
                  {phoneApproval.action === "call" ? "Call" : "Send"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          phoneApproval && (
            <div className="perm-overlay">
              <div className="perm-dialog" role="alertdialog" aria-label="Action approval required">
                <div className="perm-icon">
                  <Icon name={phoneApproval.risk === "R3" ? "shield" : "alert"} size={26} />
                </div>
                <div className="perm-kicker">
                  {phoneApproval.risk === "R3" ? "Critical action" : "Confirm this action"}
                </div>
                <div className="perm-desc">
                  JARVIS wants to <strong>{phoneApproval.reason}</strong>.
                </div>
                <div className="perm-sub">
                  {phoneApproval.risk === "R3"
                    ? "This can move money, change credentials, or delete things. Approve only if you asked for it."
                    : "This has an effect outside the phone (sending, sharing, posting or calling)."}
                </div>
                <div className="perm-actions">
                  <button className="perm-deny" onClick={() => resolvePhoneApproval("deny")}>
                    Deny
                  </button>
                  <button className="perm-approve" onClick={() => resolvePhoneApproval("allow")}>
                    Allow once
                  </button>
                </div>
                {/* Never offered for R3 — a payment/credential/deletion step re-asks
                every time, however many the task needs. */}
                {phoneApproval.risk === "R2" && (
                  <div className="perm-actions">
                    <button
                      className="perm-approve"
                      onClick={() => resolvePhoneApproval("allow_task")}
                    >
                      Allow for this task
                    </button>
                  </div>
                )}
              </div>
            </div>
          )
        )}

        {/* ── "Which Priya?": a name matched several people. Picking sends nothing; the
          send or call is still confirmed on its own card next. ── */}
        {phoneChoice && !phoneApproval && (
          <div className="perm-overlay">
            <div className="perm-dialog" role="alertdialog" aria-label={phoneChoice.question}>
              <div className="perm-icon">
                <Icon name="message" size={26} />
              </div>
              <div className="perm-desc">
                <strong>{phoneChoice.question}</strong>
              </div>
              {phoneChoice.detail && <div className="perm-sub">{phoneChoice.detail}</div>}
              {phoneChoice.options.map((name, i) => (
                <div className="perm-actions" key={`${i}-${name}`}>
                  <button className="perm-approve" onClick={() => resolvePhoneChoice(i)}>
                    {name}
                  </button>
                </div>
              ))}
              <div className="perm-actions">
                <button className="perm-deny" onClick={() => resolvePhoneChoice("cancel")}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Mid-task clarify: the autopilot needs one answer to proceed ── */}
        <ClarifyPrompt
          key={clarifyRequest?.id}
          request={clarifyRequest}
          onRespond={respondClarify}
        />
      </ChatFixContext.Provider>
    </PageBarContext.Provider>
  );
}
