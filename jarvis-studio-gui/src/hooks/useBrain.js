/* useBrain — ANDROID FORK
 *
 * The on-device replacement for useWebSocket. On a phone there is no Python backend
 * to talk to over a WebSocket; the assistant "brain" runs in-app (TypeScript). This
 * hook exposes the SAME shape useWebSocket returns, so App.jsx and the whole HUD work
 * unchanged — but sendMessage() routes to the in-app brain instead of a socket.
 *
 * It is a composition: each domain is a hook (or plain module) in ./brain/ —
 *   storage.js          stored config, PC/TV records and their sanitizers, BrainConfig
 *   useStoredConfig.js  config + Keystore secrets, Settings writes (sendConfig)
 *   useTaskCenter.js    agent/workflow tasks, phone STOP flag + approvals, native journal
 *   useHud.js           uiCommand, agenda, command log, screen look, onDispatched
 *   usePcLink.js        paired PC link, runPcTask gate, PC dialogs (+ pcEvents.js)
 *   useRemoteScreen.js  live view, control lease, direct input, hard stop
 *   useTvLink.js        the TV (network ADB)
 *   useCastLink.js      the chosen Google Cast device
 *   useTaskStops.js     STOP at every scope + the cross-app STOP overlay
 *   useChatTurns.js     sendMessage/sendUpload/runAction, PC commands, agent + modes
 *   useWhatsApp.js      WhatsApp commands on the phone
 *   useTelegram.js      Telegram messages to the user's JARVIS bot
 *   useAutoTurns.js     timed routines and shared links
 *   useConversations.js transcript hydration, greeting, saved conversations
 *   useMemorySync.js    Memory view, one memory with the PC, nightly digest
 *   useVoice.js         speech out (useSpeech) and in: listen, assistant button, wake word
 *   useDevicePanels.js  telemetry, accessibility state, location pin, network + weather
 *   useModels.js        model discovery, pooled catalogs, ranking, Repair
 * State and refs more than one domain touches are owned here and handed down. The
 * hooks run in this order on purpose: effects fire in call order, and the brain must
 * exist before the pollers that start turns (WhatsApp, Telegram, routines, shares, assist)
 * first tick, while the workflow subscription must exist before the brain recovers
 * interrupted runs.
 */

import { runSelfTest } from "../brain/selfTest";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createBrain } from "../brain";
import { createStore } from "../brain/memory/store";
import { MemorySyncExchange } from "../brain/memory/sync";
import { normalizeWakeSensitivity } from "../brain/platform/wakeword";
import { useChatActivity } from "./useChatActivity";
import { WA_MODES, kv, nativeMcpTokens, reachableModels, toBrainConfig } from "./brain/storage";
import { McpClient } from "../brain/remote/mcp";
import { useWarnings } from "./brain/useWarnings";
import { useStoredConfig } from "./brain/useStoredConfig";
import { useTaskCenter } from "./brain/useTaskCenter";
import { useHud } from "./brain/useHud";
import { usePcLink } from "./brain/usePcLink";
import { useTvLink } from "./brain/useTvLink";
import { useCastLink } from "./brain/useCastLink";
import { useTaskStops } from "./brain/useTaskStops";
import { useChatTurns } from "./brain/useChatTurns";
import { useWhatsApp } from "./brain/useWhatsApp";
import { useTelegram } from "./brain/useTelegram";
import { useAutoTurns } from "./brain/useAutoTurns";
import { useBackgroundTurns } from "./brain/useBackgroundTurns";
import { useConversations } from "./brain/useConversations";
import { useMemorySync } from "./brain/useMemorySync";
import { useSpeech, useVoice } from "./brain/useVoice";
import { useHandsFree } from "./brain/useHandsFree";
import { useDevicePanels } from "./brain/useDevicePanels";
import { useModels } from "./brain/useModels";
import { preconnect } from "../brain/providers/preconnect";
import { taskStartLine } from "../brain/taskStartLine";
import { webSpeechTTS } from "../brain/platform/webspeech";
import { restingFor } from "../brain/routes";

export { loadPcConfigFromStore, sanitizePcConfig, sanitizeTvConfig } from "./brain/storage";

// Automatic model fallback is routine routing, not a user-facing alert. Keep the
// route/reason in diagnostics while real failures still use pushWarning.
const logModelFallback = (text) => console.info("[model fallback]", text);

export function useBrain() {
  const { warnings, pushWarning, dismissWarning } = useWarnings();
  const {
    stored,
    setStored,
    storedRef,
    secretsReady,
    hasKey,
    sendConfig,
    conversationMode,
    setConversationModeOn,
  } = useStoredConfig(pushWarning);
  // Hands-free with earbuds: the audio route and what JARVIS does with it (useVoice's
  // barge-in and follow-up window, useChatTurns' driving profile).
  const { handsFree, handsFreeRef } = useHandsFree({ stored });
  const [status, setStatus] = useState("idle");
  const [messages, setMessages] = useState([]);
  const tasks = useTaskCenter();
  const { agentTasks, setAgentTasks, phoneTaskStopRef, taskCenterActive } = tasks;

  // ── Shared refs ─────────────────────────────────────────────────────────────
  const memoryRef = useRef(null);
  if (memoryRef.current == null) memoryRef.current = createStore();
  // The brain uses a config getter so it always reads the latest credentials without needing recreation.
  const brainRef = useRef(null);
  // The core: send a user turn to the in-app brain and append its reply.
  const busyRef = useRef(false);
  // True once the user has actively used JARVIS this run (not just the auto-greeting)
  // — used to gate the one-time "draw over other apps" permission prompt so it never
  // fires on the launch greeting, only after a real interaction.
  const userInteractedRef = useRef(false);
  const listeningRef = useRef(false);
  const listenStartingRef = useRef(false);
  // How a spoken request was heard (turn timings): set by voice, read by sendMessage.
  const voiceMarksRef = useRef(null);
  // True while a turn whose request the user spoke is running (useChatTurns).
  const spokenTurnRef = useRef(false);
  // True while "Hey Jarvis"'s command is being recorded (useVoice): a turn's reply waits.
  const wakeCaptureRef = useRef(false);
  // One memory with the PC: set by useMemorySync, once the memory view exists.
  const syncMemoryRef = useRef(null);
  const memorySyncedRef = useRef(null);
  const memorySyncExchangeRef = useRef(new MemorySyncExchange());
  // A command the paired PC sent (phone.command): set by useChatTurns, with sendMessage.
  const pcCommandRef = useRef(null);
  // The running chat turn's STOP (an AbortController): set by useChatTurns, fired by
  // useTaskStops so STOP cancels the model call in flight instead of waiting it out.
  const turnAbortRef = useRef(null);

  const panels = useDevicePanels({ stored, setStored, pushWarning });
  const hud = useHud({ syncMemoryRef, sendManualLocation: panels.sendManualLocation });
  const { emitUiCommand, onDispatched } = hud;
  const {
    begin: beginChat,
    restore: restoreChat,
    remove: removeChatActivity,
  } = useChatActivity(memoryRef, setMessages, pushWarning);

  const pc = usePcLink({
    pushWarning,
    setAgentTasks,
    phoneTaskStopRef,
    memorySyncExchangeRef,
    syncMemoryRef,
    memorySyncedRef,
    pcCommandRef,
  });
  const { pcRef, remote } = pc;
  const { tvConfig, tv, pairTV, unpairTV } = useTvLink();
  const cast = useCastLink();
  const { castTv } = cast;
  // The user's MCP servers (brain/remote/mcp.ts): one client for the app's life.
  const [mcp] = useState(() => new McpClient(kv, nativeMcpTokens));
  const { muted, mutedRef, setMute, stopSpeech, speak } = useSpeech({
    setStatus,
    busyRef,
    listeningRef,
    listenStartingRef,
    stored,
    setStored,
    pushWarning,
  });
  const { stopPhoneTask, stopTask, stopAllTasks } = useTaskStops({
    journaledPhone: tasks.journaledPhone,
    requestPhoneStop: tasks.requestPhoneStop,
    agentTasksRef: tasks.agentTasksRef,
    setAgentTasks,
    pcRef,
    turnAbortRef,
    pcPasskeyGateRef: pc.pcPasskeyGateRef,
    nextControlLeaseEnvelope: pc.nextControlLeaseEnvelope,
    clearControlLease: pc.clearControlLease,
    pushWarning,
    taskCenterActive,
    status,
    stopSpeech,
    userInteractedRef,
  });

  const {
    onAgentEvent: showAgentEvent,
    taskPlatform,
    authorizePhoneAction,
    askPhoneChoice,
  } = tasks;
  // A long task started on a spoken request says so at once ("On it: open Spotify."), so
  // a minute's work isn't met with silence. Only for a request the user spoke, never one
  // from WhatsApp, Telegram or the PC, and not while muted or listening.
  const onAgentEvent = useCallback(
    (ev) => {
      showAgentEvent(ev);
      if (!spokenTurnRef.current || mutedRef.current) return;
      if (listeningRef.current || listenStartingRef.current) return;
      const line = taskStartLine(ev);
      if (line) void webSpeechTTS.speak(line);
    },
    [showAgentEvent, mutedRef],
  );
  useEffect(() => {
    brainRef.current = createBrain({
      getConfig: () => toBrainConfig(storedRef.current),
      platform: taskPlatform,
      memory: memoryRef.current,
      remote,
      tv,
      castTv,
      mcp,
      onAgentEvent,
      onUiCommand: emitUiCommand,
      onFallback: logModelFallback,
      shouldStopPhoneTask: () => phoneTaskStopRef.current,
      authorizePhoneAction,
      askPhoneChoice,
      onDispatched,
    });
  }, [
    remote,
    tv,
    castTv,
    mcp,
    onAgentEvent,
    emitUiCommand,
    taskPlatform,
    authorizePhoneAction,
    askPhoneChoice,
    onDispatched,
    storedRef,
    phoneTaskStopRef,
  ]);

  const chat = useChatTurns({
    brainRef,
    busyRef,
    userInteractedRef,
    mutedRef,
    voiceMarksRef,
    spokenTurnRef,
    wakeCaptureRef,
    phoneTaskStopRef,
    turnAbortRef,
    storedRef,
    secretsReady,
    pcRef,
    pcCommandRef,
    setStatus,
    beginChat,
    pushWarning,
    sendConfig,
    handsFreeRef,
  });
  const { sendMessage } = chat;
  const { waAccess, pcUp } = useWhatsApp({
    stored,
    secretsReady,
    pcPaired: Boolean(pc.pcConfig?.host),
    pcState: pc.pcState,
    busyRef,
    brainRef,
    phoneTaskStopRef,
    setStatus,
    beginChat,
    pushWarning,
  });
  const { telegram } = useTelegram({
    stored,
    busyRef,
    brainRef,
    phoneTaskStopRef,
    setStatus,
    beginChat,
    pushWarning,
  });
  useBackgroundTurns({ stored, pcUp, busyRef, beginChat });
  useAutoTurns({
    secretsReady,
    busyRef,
    listeningRef,
    brainRef,
    sendMessage,
    pushWarning,
    tvSetUp: Boolean(tvConfig),
    castSetUp: Boolean(cast.castConfig),
  });
  const convo = useConversations({
    memoryRef,
    setMessages,
    restoreChat,
    removeChatActivity,
    hasKey,
    speak,
    pushWarning,
  });
  const { memory, listMemory, rememberFact, forgetMemory } = useMemorySync({
    memoryRef,
    pcRef,
    pcHostId: pc.pcConfig?.hostId,
    memorySyncExchangeRef,
    syncMemoryRef,
    memorySyncedRef,
    vertexSaJson: stored.vertexSaJson,
    stored,
    storedRef,
    secretsReady,
    busyRef,
    listeningRef,
    pushWarning,
    removeChatActivity,
    refreshConversations: convo.refreshConversations,
  });
  // A request is on its way (the mic opened, a text box was focused): open the model
  // hosts' connections now, so the first call doesn't start with DNS, TCP and TLS. Keyless
  // and quota-free (providers/preconnect.ts); a no-op off the device or within 45 s.
  const warmUp = useCallback(() => {
    try {
      preconnect(toBrainConfig(storedRef.current));
    } catch {
      /* only a head start: the request opens its own connection anyway */
    }
  }, [storedRef]);
  // For Blip's resting badge: how long until a model can answer, when every one is
  // resting after its limit (routes.ts restingFor). A function, read on Blip's tick.
  const modelsRestMs = useCallback(() => {
    try {
      return restingFor(toBrainConfig(storedRef.current));
    } catch {
      return null;
    }
  }, [storedRef]);
  const voice = useVoice({
    stored,
    setStored,
    secretsReady,
    setStatus,
    busyRef,
    brainRef,
    listeningRef,
    listenStartingRef,
    voiceMarksRef,
    wakeCaptureRef,
    sendMessage,
    pushWarning,
    warmUp,
    speak,
    status,
    handsFree,
  });
  // Stop also reaches a request that is still being heard or written out: no turn yet.
  const { cancelListen } = voice;
  const stopEverything = useCallback(() => {
    void cancelListen();
    stopAllTasks();
  }, [cancelListen, stopAllTasks]);
  const { availableModels, routing, refreshModels, rerankModels, repairSetup } = useModels({
    stored,
    secretsReady,
    pushWarning,
  });

  const pcVersion = pc.pcVersion;
  const sysInfo = useMemo(() => {
    const cfg = toBrainConfig(stored);
    return {
      needs_setup: secretsReady ? !hasKey : undefined,
      ecosystem_beta: stored.ecosystemBeta === true,
      update_channel: stored.updateChannel === "beta" ? "beta" : "stable",
      pc_version: pcVersion,
      has_vertex_sa: Boolean(stored.vertexSaJson),
      vertex_project: cfg.vertexProject || "",
      has_groq_key: Boolean(stored.groqKey),
      has_gemini_key: Boolean(stored.geminiKey),
      has_openrouter_key: Boolean(stored.openrouterKey),
      has_mistral_key: Boolean(stored.mistralKey),
      has_nvidia_key: Boolean(stored.nvidiaKey),
      has_tavily_key: Boolean(stored.tavilyKey),
      has_keenable_key: Boolean(stored.keenableKey),
      storage_dir: "device",
      model_override: stored.model || "",
      // The provider the user scoped routing to ("auto" or an id). Resolved, not
      // raw: a provider whose key was removed reads back as auto.
      provider_mode: cfg.providerScope || "auto",
      wake_word: stored.wakeWord !== false,
      wake_sensitivity: normalizeWakeSensitivity(stored.wakeSensitivity),
      tts_voice: stored.ttsVoice || "",
      speech_languages: stored.speechLanguages || "en",
      hands_free: stored.handsFree === true,
      auto_switch_models: stored.autoSwitchModels !== false,
      tts: "android",
      platform: "android",
      provider: cfg.tier,
      model: cfg.model,
      available_models: availableModels,
      reachable_models: reachableModels(routing.models),
      routing,
      manual_location: stored.pinnedLocation
        ? { label: stored.pinnedLocation, lat: null, lon: null }
        : null,
      allowed_dirs: [],
      calendar_sync: stored.calendarSync !== false,
      pc_commands: stored.pcCommands !== false,
      agent_mode: stored.agentMode === true,
      wa_mode: WA_MODES.has(stored.waMode) ? stored.waMode : "off",
      wa_allowed: typeof stored.waAllowed === "string" ? stored.waAllowed : "",
      wa_access: waAccess,
      telegram_on: stored.telegramOn === true,
      bg_answer: stored.bgAnswer === true,
      telegram_allowed: typeof stored.telegramAllowed === "string" ? stored.telegramAllowed : "",
      has_telegram_token: Boolean(stored.telegramToken),
      telegram_state: telegram.state,
      telegram_bot: telegram.bot,
      telegram_strangers: telegram.strangers,
    };
  }, [hasKey, secretsReady, stored, availableModels, routing, waAccess, telegram, pcVersion]);

  // Mirror useWebSocket's return shape exactly so the HUD works unchanged. Fields
  // that have no phone meaning (yet) return inert defaults.
  return {
    status,
    messages,
    warnings,
    sysInfo,
    isConnected: true, // in-app brain — always "connected" → boot overlay clears
    wakeTriggered: voice.wakeTriggered,
    appControlOn: panels.appControlOn,
    telemetry: panels.telemetry,
    netInfo: panels.netInfo,
    weather: panels.weather,
    schedule: hud.schedule,
    uiCommand: hud.uiCommand,
    permissionRequest: pc.permissionRequest,
    pcPasskeyRequest: pc.pcPasskeyRequest,
    respondPcPasskey: pc.respondPcPasskey,
    clarifyRequest: pc.clarifyRequest,
    muted,
    commands: hud.commands,
    clearCommands: hud.clearCommands,
    recordings: {},
    browserState: { open: false, url: "", title: "", available: false, approved: false },
    controlState: { armed: false, available: false, seconds_left: 0, paused: false },
    screen: hud.screen,
    alwaysOn: voice.alwaysOn,
    conversationMode,
    activeApp: null,
    overlay: { enabled: false, mode: "except", apps: [] },
    agentTasks,
    taskCenterTasks: [...agentTasks, ...tasks.visibleWorkflowTasks],
    turnTimings: chat.turnTimings,
    taskCenterActive,

    // A consequential (R2/R3) phone action waiting on the user's decision, and the
    // resolver the approval sheet calls with "allow" / "allow_task" / "deny".
    phoneApproval: tasks.phoneApproval,
    resolvePhoneApproval: tasks.resolvePhoneApproval,
    editPhoneApproval: tasks.editPhoneApproval,
    holdPhoneApproval: tasks.holdPhoneApproval,
    // "Which Priya?": a choice between people named alike, and the resolver its sheet calls
    // with the index picked or "cancel".
    phoneChoice: tasks.phoneChoice,
    resolvePhoneChoice: tasks.resolvePhoneChoice,
    conversations: convo.conversations,
    memory,
    listMemory,
    rememberFact,
    forgetMemory,
    setupProgress: null,

    // Remote PC (Phase 3) — pairing state + controls for the pairing screen.
    pcConfig: pc.pcConfig,
    pcState: pc.pcState,
    pairPC: pc.pairPC,
    unpairPC: pc.unpairPC,
    // Its read-only tools (remote/pcTools.ts): Settings' switch and what it lists.
    pcTools: pc.pcTools,
    // Phone and PC as one (remote/deviceLink.ts): Settings' switch and the PC's presence.
    deviceLink: pc.deviceLink,
    // The user's MCP servers (remote/mcp.ts): Settings ▸ Advanced ▸ Tool servers.
    mcp,

    // The user's TV (network ADB) — set up from the same Remote screen.
    tvConfig,
    pairTV,
    unpairTV,
    // The chosen Google Cast device — Settings ▸ "Find Cast devices".
    castConfig: cast.castConfig,
    castFound: cast.castFound,
    castScanning: cast.castScanning,
    findCast: cast.findCast,
    pickCast: cast.pickCast,
    forgetCast: cast.forgetCast,

    // Remote desktop (live WebRTC screen view + direct control).
    screenState: pc.screenState,
    screenDetail: pc.screenDetail,
    screenStream: pc.screenStream,
    controlArmed: pc.controlArmed,
    controlSecondsLeft: pc.controlSecondsLeft,
    startScreen: pc.startScreen,
    stopScreen: pc.stopScreen,
    armControl: pc.armControl,
    disarmControl: pc.disarmControl,
    sendRemoteInput: pc.sendRemoteInput,

    dismissWarning,
    clearAgentTasks: tasks.clearAgentTasks,
    sendConfig,
    refreshModels,
    rerankModels,
    repairSetup,
    // Settings ▸ Diagnostics ▸ Run self-test (brain/selfTest.ts): read-only checks, the one
    // dispatch being get_time through the brain's own entry.
    selfTest: (inputs) =>
      runSelfTest({
        ...inputs,
        executeAction: brainRef.current
          ? (spec) => brainRef.current.executeAction(spec)
          : undefined,
      }),
    sendMessage,
    warmUp,
    sendCommand: chat.sendCommand,
    setPcCommandMode: chat.setPcCommandMode,
    activeAgent: chat.activeAgent,
    pickAgent: chat.pickAgent,
    triggerListen: voice.triggerListen,
    stopSpeech,
    stopControl: pc.stopRemoteControl,
    phoneTaskActive: tasks.phoneTaskActive,
    modelsRestMs,
    stopPhoneTask,
    assistCompact: voice.assistCompact,
    leaveAssist: voice.leaveAssist,
    stopTask,
    stopAllTasks: stopEverything,
    checkWorkflowTask: chat.checkWorkflowTask,
    resumeWorkflowTask: chat.resumeWorkflowTask,
    pauseControl: () => {},
    sendCorrection: () => {},
    finishListen: voice.finishListen,
    pttStart: voice.startListen,
    cancelListen: voice.cancelListen,
    wakeRecording: voice.wakeRecording,
    gesturePcAction: pc.gesturePcAction,

    resetConversation: convo.resetConversation,
    newConversation: convo.newConversation,
    openConversation: convo.openConversation,
    deleteConversation: convo.deleteConversation,
    listConversations: convo.listConversations,
    clearConversations: convo.clearConversations,
    sendManualLocation: panels.sendManualLocation,
    respondPermission: pc.respondPermission,
    respondClarify: pc.respondClarify,
    setMute,
    runAction: chat.runAction,
    setBrowserOpen: () => {},
    sendUpload: chat.sendUpload,
    searchNext: chat.searchNext,
    setSearchNext: chat.setSearchNext,
    sendScreen: hud.sendScreen,
    setAlwaysOnMode: voice.setAlwaysOnMode,
    setConversationModeOn,
    wsSend: () => false,
  };
}
