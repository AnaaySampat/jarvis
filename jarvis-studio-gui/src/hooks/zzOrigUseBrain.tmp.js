/* useBrain — ANDROID FORK
 *
 * The on-device replacement for useWebSocket. On a phone there is no Python backend
 * to talk to over a WebSocket; the assistant "brain" runs in-app (TypeScript). This
 * hook exposes the SAME shape useWebSocket returns, so App.jsx and the whole HUD work
 * unchanged — but sendMessage() routes to the in-app brain instead of a socket.
 *
 * Phase 1 scope: text chat (BYO key → LLM → reply), local config + conversation.
 * Voice (STT/TTS), info-tools, and on-phone control land in later Phase 1/2 steps.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createBrain } from "../brain";
import { WorkflowJournal, subscribeWorkflows } from "../brain/workflow";
import { workflowTask } from "./workflowTasks";
import { useChatActivity, publicChatError } from "./useChatActivity";
import { resolveBrainConfig } from "../brain/resolveConfig";
import * as quota from "../brain/quota";
import {
  androidPlatform,
  homeNetwork,
  pollRoutineTap,
  pollAssist,
  closeAssist,
  pollShare,
  pollWhatsapp,
  whatsappConfig,
  whatsappReply,
  wolSend,
} from "../brain/platform";
import { createStore, makeKV, readJson, writeJson } from "../brain/memory/store";
import { applyRemote, localChanges, MemorySyncExchange } from "../brain/memory/sync";
import { digestDue, runDigest } from "../brain/memory/digest";
import { configReady } from "../brain/config";
import { WA_ASLEEP_REPLY, whatsappDecision } from "../brain/whatsapp";
import { makeProvider } from "../brain/providers";
import { LocationService } from "../brain/tools/location";
import { getTodaySchedule, onScheduleChange } from "../brain/schedule/store";
import {
  dueRoutines,
  markRoutineRan,
  routineTurn,
  syncRoutineAlarms,
  tappedRoutine,
} from "../brain/schedule/routines";
import {
  applyScreenAction,
  loadScreenConfig,
  patchScreenConfig,
} from "../brain/mobile/screenConfig";
import { RemotePC, sanitizeWakeTargets } from "../brain/remote/pc";
import { TaskPasskeyPrompt } from "../brain/remote/taskPasskeyPrompt";
import { GestureRequests } from "../gestures/request";
import { linkUrl, nativeTvShell, normMac, parseLink, tvAddresses } from "../brain/remote/tv";
import { RemoteScreen } from "../brain/remote/webrtcScreen";
import { invoke } from "@tauri-apps/api/core";
import { authenticate, checkStatus } from "@tauri-apps/plugin-biometric";
import { webSpeechTTS } from "../brain/platform/webspeech";
import { END_SILENCE_MS, MicRecorder, isNoiseTranscript, transcribe } from "../brain/platform/stt";
import { timingLine } from "../brain/turnTiming";
import { fileKind, PDF_CAP, textFile } from "../brain/attachments";
import { isOffline } from "../brain/tools/httpClient";
import {
  normalizeWakeSensitivity,
  setWakeSensitivity,
  syncWakeWord,
} from "../brain/platform/wakeword";
import { syncStopOverlay } from "../brain/platform/stopOverlay";
import { subscribeTelemetry } from "../brain/platform/deviceTelemetry";
import { resolveAmbientLocation, netInfoFrom, fetchPanelWeather } from "../brain/platform/ambient";
import { discoverModels } from "../brain/providers/models";
import { isDead as isModelDead, refreshCatalog } from "../brain/providers/catalog";
import { listPlaybooks, removePlaybook } from "../brain/memory/proceduralLearning";
import {
  estimateUnknown as estimateUnknownModels,
  subscribe as subscribeRanking,
  summary as rankingSummary,
} from "../brain/modelRanker";
import { agentImageSrc } from "./agentActivity";
import {
  ACTIVE_TASK_STATES,
  TERMINAL_TASK_STATES,
  bindNativeTask,
  clearKnownRemoteTaskCursors,
  forgetNativeTaskIds,
  loadKnownNativeTaskIds,
  loadKnownRemoteTaskCursors,
  loadRecoveredTaskShells,
  markTaskStopping,
  reduceNativeCheckpoint,
  reduceNativeStatus,
  reduceRemoteTaskEvent,
  reduceRemoteTaskSnapshot,
  reduceTaskCenterAgentEvent,
  rememberNativeTaskId,
  rememberRemoteTaskCursor,
} from "./taskCenter";
import { inTauri } from "../brain/tools/httpClient";
import { createControlLeaseTracker } from "./controlLease";
import {
  CONFIG_SECRET_FIELDS,
  hydrateConfigSecrets,
  loadAndAccumulateLegacyConfig,
  savePublicConfig,
} from "../brain/configSecrets";

// Nothing that parks a task on a promise may park it FOREVER. A prompt can go
// unanswered for reasons that have nothing to do with the user ignoring it — most
// importantly, a phone task drives another app, so an in-app prompt can sit behind
// WhatsApp where nobody can see it. Without a deadline that isn't a slow task, it's
// a permanently wedged one: the operator is stuck inside the await, so it never
// reaches its own STOP check either, and only a force-stop clears it. A timeout
// turns the worst case into a clean, honest refusal.
const PROMPT_TIMEOUT_MS = 90_000;
// Longest a single push-to-talk recording may run before it sends itself. Without
// a ceiling a forgotten second tap leaves listeningRef true, and isBusy() reads it,
// so "Hey Jarvis" goes quietly dead for the rest of the session.
const MAX_LISTEN_MS = 30_000;

// Automatic model fallback is routine routing, not a user-facing alert. Keep the
// route/reason in diagnostics while real failures still use pushWarning.
const logModelFallback = (text) => console.info("[model fallback]", text);

const CONFIG_KEY = "jarvis.android.config.v1";
const PC_KEY = "jarvis.android.pc.v1";
const TV_KEY = "jarvis.android.tv.v1";
// The PC's network adapters for Wake-on-LAN, from its signed auth.ready. Kept apart
// from PC_KEY: rewriting the pairing record would rebuild (and reconnect) the link.
const PC_WAKE_KEY = "jarvis.android.pcwake.v1";
// The last share from another app this WebView handled (ShareInbox.kt boot:seq).
const SHARE_KEY = "jarvis.android.share.v1";
// One memory with the PC (brain/memory/sync.ts): which PC, when this phone last sent
// (phone clock), and the PC's cursor from its last reply (PC clock).
const MEMORY_SYNC_KEY = "jarvis.android.memorysync.v1";
const COMMANDS_KEY = "jarvis.android.commands.v1";

const kv = makeKV();

// "When I get home" (ArrivalWatcher.kt): the TV or PC answering on its home address
// means the phone's Wi-Fi is home. Told at most every 10 minutes; idempotent natively.
let homeMarkedAt = 0;
function markHomeNetwork() {
  if (Date.now() - homeMarkedAt < 10 * 60_000) return;
  homeMarkedAt = Date.now();
  void homeNetwork("mark");
}
const pendingLegacyConfigSecrets = {};

const nativeConfigSecretBridge = {
  get: (name) => invoke("plugin:phone|config_secret_get", { name }),
  set: (name, value) => invoke("plugin:phone|config_secret_set", { name, value }),
  delete: (name) => invoke("plugin:phone|config_secret_delete", { name }),
};

function loadStored() {
  return loadAndAccumulateLegacyConfig(kv, CONFIG_KEY, pendingLegacyConfigSecrets, {});
}
function saveStored(cfg) {
  savePublicConfig(kv, CONFIG_KEY, cfg);
}

function loadCommands() {
  return readJson(kv, COMMANDS_KEY, []);
}
function saveCommands(list) {
  writeJson(kv, COMMANDS_KEY, list.slice(-80));
}

// The TV record is just its LAN address (plus the model it reported, for display, and
// its MAC, for waking it from off). The ADB key that lets this phone in lives natively
// (TvAdb.kt), never in WebView storage.
export function sanitizeTvConfig(value) {
  // One TV, one or more addresses: its home IP, then optionally its Tailscale IP.
  const host = tvAddresses(String(value?.host ?? "")).join(", ");
  if (!host) return null;
  const model = String(value?.model ?? "")
    .trim()
    .slice(0, 80);
  const mac = normMac(value?.mac);
  return { host, ...(model ? { model } : {}), ...(mac ? { mac } : {}) };
}

// Paired-PC records are public routing/identity pins only. This allowlist is also
// a one-way migration boundary: legacy bearer/TURN credentials and unknown fields
// are removed on first read and can never be written back to WebView storage.
export function sanitizePcConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const cleanText = (field, max = 4096) =>
    typeof field === "string" && field.trim() && field.trim().length <= max ? field.trim() : "";
  const cleanHost = (field) => {
    const host = cleanText(field, 253);
    // No whitespace, URL delimiters, backslash or control characters in a host.
    const bad = /[\s/?#@\\]/.test(host) || [...host].some((c) => c.charCodeAt(0) < 0x20);
    return host && !bad ? host : "";
  };
  const host = cleanHost(value.host);
  const hostId = cleanText(value.hostId, 256);
  const hostFingerprint = cleanText(value.hostFingerprint, 512);
  const hostPublicKey = cleanText(value.hostPublicKey, 8192);
  const pairingChallengeId = cleanText(value.pairingChallengeId, 512);
  const deviceName = cleanText(value.deviceName, 120);
  const port =
    value.port === undefined || value.port === null || value.port === ""
      ? 8765
      : Number(value.port);
  if (
    !host ||
    !hostId ||
    !hostFingerprint ||
    !hostPublicKey ||
    !pairingChallengeId ||
    !deviceName ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return null;
  const result = {
    host,
    port,
    secure: Boolean(value.secure),
    hostId,
    hostFingerprint,
    hostPublicKey,
    pairingChallengeId,
    deviceName,
  };
  const altHost = cleanHost(value.altHost);
  if (altHost && altHost !== host) result.altHost = altHost;
  return result;
}

export function loadPcConfigFromStore(store = kv) {
  const clean = sanitizePcConfig(readJson(store, PC_KEY, null));
  if (!clean) {
    store.remove(PC_KEY);
    return null;
  }
  writeJson(store, PC_KEY, clean);
  return clean;
}

// null when no cryptographically pinned PC is paired.
function loadPcConfig() {
  return loadPcConfigFromStore(kv);
}
function savePcConfig(cfg) {
  if (!cfg) {
    kv.remove(PC_KEY);
    return false;
  }
  const clean = sanitizePcConfig(cfg);
  if (!clean) {
    kv.remove(PC_KEY);
    return false;
  }
  writeJson(kv, PC_KEY, clean);
  return true;
}

// Settings ▸ Models: every chat model the current keys reach, per provider. Read off
// smart routing's ranking, which holds exactly what each keyed provider's own model
// listing returned (non-chat models already dropped) and forgets a provider when its
// key goes. Pooled models that 404'd with this key are left out.
const PICKER_ORDER = ["gemini", "vertex", "groq", "openrouter", "nvidia", "mistral"];
function reachableModels(ranked = []) {
  return PICKER_ORDER.map((provider) => ({
    provider,
    models: ranked
      .filter((m) => m.provider === provider && !isModelDead(provider, m.model))
      .map((m) => m.model),
  })).filter((g) => g.models.length > 0);
}

// Stored keys → BrainConfig (tier follows provider_mode + selected model).
function toBrainConfig(stored) {
  const cfg = resolveBrainConfig(stored);
  return {
    ...cfg,
    conversationMode: Boolean(stored.conversationMode),
    // Absent means on: mirroring is the default, opting out is the deliberate act.
    calendarSync: stored.calendarSync !== false,
    // Same convention — falling back to a working model is the default.
    autoSwitchModels: stored.autoSwitchModels !== false,
  };
}

/** A phone photo is 3–12 MB and the model gets it on every tool round of the turn: send a
 *  JPEG no longer than 1536 px a side (Gemini scales larger ones down anyway). */
async function shrinkToJpeg(file, maxSide = 1536) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

const uid = () => `${Date.now()}_${Math.floor(performance.now() * 1000) % 100000}`;
// How long a command from the PC waits for a turn in progress (the PC gives up at 45 s).
const PC_COMMAND_WAIT_MS = 30_000;
// WhatsApp on the phone (brain/whatsapp.ts): how often JS looks for commands.
const WA_POLL_MS = 1_500;
const WA_MODES = new Set(["off", "pc_off", "always"]);

// True for a same-LAN address (RFC-1918 private range or loopback). Tailscale's
// 100.64.0.0/10 CGNAT range, public IPs and hostnames all read as "remote" — used to
// pick a lighter WebRTC screen stream off-LAN so it doesn't flicker (see startScreen).
function isPrivateLanHost(host) {
  const h = (host || "").trim().toLowerCase();
  if (h === "localhost" || h.startsWith("127.")) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false; // hostname / IPv6 / non-dotted → treat as remote
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  return false; // includes 100.64/10 (Tailscale) and all public IPs
}

export function useBrain() {
  const [stored, setStored] = useState(loadStored);
  const [secretsReady, setSecretsReady] = useState(() => !inTauri());
  const [status, setStatus] = useState("idle");
  const [messages, setMessages] = useState([]);
  const [conversationHydrated, setConversationHydrated] = useState(false);
  const [warnings, setWarnings] = useState([]);
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false); // read inside async sendMessage (state would be stale)
  const [conversations, setConversations] = useState([]);
  const [agentTasks, setAgentTasks] = useState(loadRecoveredTaskShells);
  const [workflowTasks, setWorkflowTasks] = useState([]);
  const [dismissedWorkflows, setDismissedWorkflows] = useState(new Set());
  useEffect(() => {
    const refresh = () => {
      try {
        setWorkflowTasks(new WorkflowJournal().list().map(workflowTask));
      } catch {
        setWorkflowTasks([
          {
            id: "workflow-storage-error",
            source: "workflow",
            kind: "workflow",
            goal: "Saved workflow recovery",
            status: "suspended",
            summary: "Saved work could not be read. Repair storage before running more actions.",
          },
        ]);
      }
    };
    const unsubscribe = subscribeWorkflows(refresh);
    refresh();
    return unsubscribe;
  }, []);
  const visibleWorkflowTasks = workflowTasks.filter(
    (task) =>
      (task.hasWork || task.id === "workflow-storage-error") && !dismissedWorkflows.has(task.id),
  );
  const [permissionRequest, setPermissionRequest] = useState(null);
  const [clarifyRequest, setClarifyRequest] = useState(null);
  const [pcPasskeyRequest, setPcPasskeyRequest] = useState(null);
  const pcPasskeyGateRef = useRef(null);
  if (pcPasskeyGateRef.current === null)
    pcPasskeyGateRef.current = new TaskPasskeyPrompt(setPcPasskeyRequest);
  const respondPcPasskey = useCallback((value) => pcPasskeyGateRef.current.respond(value), []);
  useEffect(() => () => pcPasskeyGateRef.current.dispose(), []);
  // JARVIS driving its own HUD (control_interface tool). App.jsx watches uiCommand.nonce.
  const [uiCommand, setUiCommand] = useState(null);
  const emitUiCommand = useCallback((cmd) => {
    if (cmd) setUiCommand({ cmd, nonce: uid() });
  }, []);
  const [schedule, setSchedule] = useState(() => getTodaySchedule());
  const [commands, setCommands] = useState(() => loadCommands());
  const [screen, setScreen] = useState(() => loadScreenConfig());
  const [conversationMode, setConversationMode] = useState(() =>
    Boolean(loadStored().conversationMode),
  );

  // Live HUD-panel data the phone can actually source (see brain/platform/*).
  const [telemetry, setTelemetry] = useState(null); // battery / network / RAM
  const [netInfo, setNetInfo] = useState(null); // public IP + city
  const [weather, setWeather] = useState(null); // current + hourly
  // Per-key discovered models for the Settings dropdown (sysInfo.available_models).
  const [availableModels, setAvailableModels] = useState([]);
  // Smart routing's ranking (brain/modelRanker.ts) → sysInfo.routing for Settings.
  const [routing, setRouting] = useState(rankingSummary);
  useEffect(() => subscribeRanking(() => setRouting(rankingSummary())), []);

  const hasKey = secretsReady && Boolean(stored.geminiKey || stored.groqKey || stored.vertexSaJson);

  const memoryRef = useRef(null);
  if (memoryRef.current == null) memoryRef.current = createStore();
  const locationRef = useRef(new LocationService(stored.pinnedLocation || ""));

  const refreshSchedule = useCallback(() => {
    setSchedule(getTodaySchedule());
  }, []);

  // Follow the store rather than the caller. A spoken "add X to my agenda" runs
  // through the brain's tool dispatch, which never touched runAction's refresh —
  // so the write landed but the panel kept showing stale state.
  useEffect(() => onScheduleChange(refreshSchedule), [refreshSchedule]);

  const logCommand = useCallback((spec, result) => {
    const entry = {
      ts: Date.now() / 1000,
      type: spec.type,
      target: spec.target || spec.command || spec.task || "",
      ok: result?.ok !== false,
      message: result?.summary || "",
    };
    setCommands((prev) => {
      const next = [...prev, entry];
      saveCommands(next);
      return next;
    });
  }, []);

  // Terminal ▸ Clear. The log is display-only, so clearing it forgets nothing JARVIS uses.
  const clearCommands = useCallback(() => {
    setCommands([]);
    saveCommands([]);
  }, []);

  // Everything that must happen after ANY action, whoever dispatched it — the HUD's
  // own buttons or the brain's tool loop. Both used to be handled only in runAction,
  // so voice-driven actions never reached the activity log and a spoken HUD restyle
  // persisted without re-rendering. The agenda is deliberately NOT here: its store
  // notifies directly (onScheduleChange), covering writes this hook never sees.
  // One memory with the PC: set further down, once the memory view exists.
  const syncMemoryRef = useRef(null);
  const memorySyncedRef = useRef(null);
  // A command the paired PC sent (phone.command): set further down, with sendMessage.
  const pcCommandRef = useRef(null);
  const onDispatched = useCallback(
    (spec, result) => {
      logCommand(spec, result);
      // Re-read rather than trust result.data: a reset returns no config, and the
      // HUD kept the old look until the next launch.
      if (spec?.type === "screen" && result?.ok) setScreen(loadScreenConfig());
      if (result?.ok && ["remember", "forget", "routine"].includes(spec?.type)) {
        setTimeout(() => void syncMemoryRef.current?.(), 1500); // one memory with the PC
      }
    },
    [logCommand],
  );

  /** `action` ({ label, run }) adds a button beside the text — e.g. "Get it". */
  const pushWarning = useCallback((text, action) => {
    setWarnings((prev) => [...prev, { text, action, id: uid() }]);
  }, []);
  const {
    begin: beginChat,
    restore: restoreChat,
    remove: removeChatActivity,
  } = useChatActivity(memoryRef, setMessages, pushWarning);

  // Credentials are hydrated only into React memory. A first launch after upgrade
  // migrates the already-purged legacy values into Android Keystore; React Strict
  // Mode may rerun this effect, so the captured ref is retained until a run settles.
  useEffect(() => {
    let cancelled = false;
    if (!inTauri()) return undefined; // secretsReady already starts true off-device
    const legacyForThisRun = { ...pendingLegacyConfigSecrets };
    void hydrateConfigSecrets(nativeConfigSecretBridge, legacyForThisRun)
      .then(({ secrets, failures }) => {
        const failed = new Set(failures.map(({ name }) => name));
        for (const name of CONFIG_SECRET_FIELDS) {
          if (!failed.has(name)) delete pendingLegacyConfigSecrets[name];
        }
        if (cancelled) return;
        setStored((prev) => ({ ...prev, ...secrets }));
        setSecretsReady(true);
        if (failures.length) {
          pushWarning(
            `Secure credential storage needs attention for: ${failures
              .map(({ name }) => name)
              .join(", ")}.`,
          );
        }
      })
      .catch(() => {
        if (cancelled) return;
        setSecretsReady(true);
        pushWarning("Android secure credential storage is unavailable.");
      });
    return () => {
      cancelled = true;
    };
  }, [pushWarning]);

  // ── Remote PC (Phase 3) ─────────────────────────────────────────────────────
  // A paired Windows PC is reached over a WebSocket to its (unchanged) Python
  // backend. The RemotePC client keeps a live connection; `pc_task` forwards a
  // whole goal to it, and its step events stream into the activity feed above.
  // A running phone_task polls this ref once per step so a HUD STOP button can
  // interrupt it (mirrors the desktop's stop-control path for pc_task, which the
  // on-phone accessibility operator never had). Reset false at the start of every
  // new phone task so a stale "stop" from a previous run can't cancel the next one.
  const phoneTaskStopRef = useRef(false);
  const requestPhoneStop = useCallback(() => {
    phoneTaskStopRef.current = true;
  }, []);

  // ── Consequential-action approval (R2/R3) ───────────────────────────────────
  // The operator classifies each action's risk and refuses to run an R2 (external
  // side effect: send/share/post/call) or R3 (payment, credentials, deletion,
  // security) one without an explicit human decision. Nothing used to supply that
  // decision, so the operator's `: "deny"` default fired every time and those
  // tasks dead-ended. This is the missing half: surface the request, park the
  // task on a promise, resolve it with whatever the user taps.
  const [phoneApproval, setPhoneApproval] = useState(null);
  const phoneApprovalResolveRef = useRef(null);

  const resolvePhoneApproval = useCallback((decision) => {
    const resolve = phoneApprovalResolveRef.current;
    phoneApprovalResolveRef.current = null;
    setPhoneApproval(null);
    // Anything that isn't an explicit allow is a denial — including dismissal.
    if (resolve) resolve(decision === "allow" || decision === "allow_task" ? decision : "deny");
  }, []);

  const authorizePhoneAction = useCallback((request) => {
    // A second request while one is already open would orphan the first task on a
    // promise that never settles. Tasks are single-flight, so this is defensive:
    // deny the newcomer rather than lose the pending one.
    if (phoneApprovalResolveRef.current) return Promise.resolve("deny");
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (phoneApprovalResolveRef.current !== settle) return;
        phoneApprovalResolveRef.current = null;
        setPhoneApproval(null);
        resolve("deny");
      }, PROMPT_TIMEOUT_MS);
      const settle = (decision) => {
        clearTimeout(timer);
        resolve(decision);
      };
      phoneApprovalResolveRef.current = settle;
      setPhoneApproval({
        risk: request.risk,
        action: request.action,
        target: request.target,
        reason: request.reason,
        text: request.text,
      });
    });
  }, []);

  const onAgentEvent = useCallback((ev) => {
    if (ev.event === "agent_message") {
      // Specialist work is grouped by its request-owned tool activity observer.
      return;
    }
    if (ev.event === "agent_task" && (ev.data?.kind === "phone" || ev.data?.kind === "tv")) {
      phoneTaskStopRef.current = false;
    }
    setAgentTasks((prev) => reduceTaskCenterAgentEvent(prev, ev));
  }, []);

  const phoneTaskActive = agentTasks.some(
    (task) => task.kind === "phone" && ACTIVE_TASK_STATES.has(task.status),
  );

  // A task that ends while an approval prompt is still open (STOP, timeout, crash)
  // must not leave the sheet stranded on screen with nothing listening behind it.
  useEffect(() => {
    if (!phoneTaskActive && phoneApprovalResolveRef.current) resolvePhoneApproval("deny");
  }, [phoneTaskActive, resolvePhoneApproval]);
  const taskCenterActive = [...agentTasks, ...visibleWorkflowTasks].some((task) =>
    ACTIVE_TASK_STATES.has(task.status),
  );

  // Intercept the native journal boundary inside the hook so the control panel
  // learns the opaque Room id even though the operator's legacy activity id is
  // intentionally separate. All calls still delegate to the same native plugin.
  const journaledPhone = useMemo(() => {
    const native = androidPlatform.phone;
    return {
      ...native,
      beginTask: native.beginTask
        ? async (spec) => {
            const result = await native.beginTask(spec);
            const resolvedTaskId = String(result?.data?.taskId || spec?.taskId || "");
            const durableSpec = { ...spec, taskId: resolvedTaskId };
            rememberNativeTaskId(resolvedTaskId);
            setAgentTasks((prev) => bindNativeTask(prev, durableSpec));
            const nativeState = String(result?.data?.state || "");
            if (result?.ok && ["succeeded", "failed", "cancelled"].includes(nativeState)) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  ...result.data,
                  taskId: resolvedTaskId,
                  state: nativeState,
                }),
              );
            }
            if (!result?.ok && resolvedTaskId) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  taskId: resolvedTaskId,
                  state: "failed",
                  result: result?.summary || "The native task journal rejected this task.",
                }),
              );
            }
            return result;
          }
        : undefined,
      checkpointTask: native.checkpointTask
        ? async (checkpoint) => {
            const result = await native.checkpointTask(checkpoint);
            if (result?.ok) {
              setAgentTasks((prev) => reduceNativeCheckpoint(prev, checkpoint));
            }
            return result;
          }
        : undefined,
      finishTask: native.finishTask
        ? async (taskId, state, resultText, verificationReceipt = "") => {
            const result = await native.finishTask(taskId, state, resultText, verificationReceipt);
            if (result?.ok) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  taskId,
                  state,
                  result: resultText,
                  verified: state === "succeeded",
                  verificationReceipt: state === "succeeded" ? verificationReceipt : "",
                }),
              );
            }
            return result;
          }
        : undefined,
      cancelTask: native.cancelTask
        ? async (taskId) => {
            setAgentTasks((prev) => markTaskStopping(prev, taskId));
            const result = await native.cancelTask(taskId);
            if (result?.ok) {
              setAgentTasks((prev) =>
                reduceNativeStatus(prev, {
                  ok: true,
                  taskId,
                  state: "cancelled",
                  cancelRequested: true,
                  result: result.summary,
                }),
              );
            }
            return result;
          }
        : undefined,
    };
  }, []);

  const taskPlatform = useMemo(
    () => ({ ...androidPlatform, phone: journaledPhone }),
    [journaledPhone],
  );

  // Keep a current snapshot for STOP callbacks and the native-status poll without
  // rebuilding either callback for every streamed step/screenshot.
  const agentTasksRef = useRef(agentTasks);
  useEffect(() => {
    agentTasksRef.current = agentTasks;
  }, [agentTasks]);

  const reconcileNativeTasks = useCallback(async (recovered = false) => {
    if (!inTauri()) return;
    const ids = recovered
      ? loadKnownNativeTaskIds()
      : agentTasksRef.current
          .filter(
            (task) =>
              task.nativeTaskId &&
              (ACTIVE_TASK_STATES.has(task.status) || task.status === "recovering"),
          )
          .map((task) => task.nativeTaskId);
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return;
    const statuses = await Promise.all(
      uniqueIds.map(async (taskId) => {
        try {
          return await invoke("plugin:phone|task_status", { taskId });
        } catch {
          return null;
        }
      }),
    );
    // A remembered id with no native row: nothing to recover, so it goes.
    const gone = uniqueIds.filter((_, i) => statuses[i]?.error === "not_found");
    forgetNativeTaskIds(gone);
    setAgentTasks((prev) =>
      statuses
        .reduce(
          (tasks, taskStatus) =>
            taskStatus ? reduceNativeStatus(tasks, taskStatus, { recovered }) : tasks,
          prev,
        )
        .filter((task) => !(task.recovered && gone.includes(task.nativeTaskId))),
    );
  }, []);

  // Activity/WebView recreation cannot be a state reset. Reconcile every retained
  // opaque id once, then poll only non-terminal tasks while this UI is mounted.
  useEffect(() => {
    let disposed = false;
    void reconcileNativeTasks(true);
    const timer = setInterval(() => {
      if (!disposed) void reconcileNativeTasks(false);
    }, 2500);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [reconcileNativeTasks]);

  const [pcConfig, setPcConfig] = useState(loadPcConfig);
  const [pcState, setPcState] = useState("idle");
  const [pcVersion, setPcVersion] = useState("");
  // WhatsApp on the phone: notification access (null until the native side says).
  const [waAccess, setWaAccess] = useState(null);
  const pcRef = useRef(null);
  const gestureRequestsRef = useRef(null);
  if (gestureRequestsRef.current === null) gestureRequestsRef.current = new GestureRequests();
  // The one-shot pairing PIN. Kept in a ref (never persisted to storage) and fed to
  // the RemotePC below; it's only needed for the first pairing.claim, after which
  // reconnects authenticate with a signed auth.response.
  const pcPinRef = useRef("");
  const pcConfigured = Boolean(pcConfig && pcConfig.host);
  const pcWakeRef = useRef(sanitizeWakeTargets(readJson(kv, PC_WAKE_KEY, [])));

  // ── The user's TV (network ADB) ─────────────────────────────────────────────
  const [tvConfig, setTvConfig] = useState(() => sanitizeTvConfig(readJson(kv, TV_KEY, null)));
  // null when no TV is set up, so `tv_control` isn't even advertised.
  const tv = useMemo(() => {
    if (!tvConfig) return null;
    // The TV's MAC is read over ADB the first time it answers, so it can be woken
    // from off next time (Wake-on-LAN, remote/tv.ts wakeTv).
    const onMac = (mac) => {
      const cur = sanitizeTvConfig(readJson(kv, TV_KEY, null));
      if (!cur || cur.host !== tvConfig.host || cur.mac === mac) return;
      const next = { ...cur, mac };
      writeJson(kv, TV_KEY, next);
      setTvConfig(next);
    };
    return nativeTvShell(tvConfig.host, undefined, {
      mac: tvConfig.mac,
      onMac,
      send: wolSend,
      onLan: markHomeNetwork,
    });
  }, [tvConfig]);
  // Saved only once the TV actually answers, which on the first connection means the
  // user accepted "Allow USB debugging?" on the TV.
  const pairTV = useCallback(async (host) => {
    const clean = sanitizeTvConfig({ host });
    if (!clean) {
      return {
        ok: false,
        summary: "That isn't a TV address — use the IP in the TV's network settings.",
      };
    }
    let mac = "";
    const shell = nativeTvShell(clean.host, undefined, {
      onMac: (m) => (mac = m),
      onLan: markHomeNetwork,
    });
    const r = await shell("getprop ro.product.model");
    if (!r.ok || r.exitCode !== 0)
      return { ok: false, summary: r.summary || "The TV didn't answer." };
    const next = sanitizeTvConfig({ ...clean, model: r.output, mac });
    writeJson(kv, TV_KEY, next);
    setTvConfig(next);
    return { ok: true, summary: `Connected to ${next.model || "the TV"}.` };
  }, []);
  const unpairTV = useCallback(() => {
    kv.remove(TV_KEY);
    setTvConfig(null);
  }, []);

  // ── Remote desktop (live WebRTC screen view + direct control) ────────────────
  // The RemoteScreen owns a WebRTC PeerConnection whose signalling rides pcRef's
  // socket. Its inbound answer/ICE events arrive through the pc onEvent stream
  // below and get routed into it. `controlArmed`/`controlSecondsLeft` mirror the
  // desktop's control_state so the UI knows when direct input is permitted.
  const [screenState, setScreenState] = useState("idle"); // idle|connecting|streaming|failed|closed
  const [screenDetail, setScreenDetail] = useState(""); // human-readable connecting sub-stage
  const [screenStream, setScreenStream] = useState(null); // MediaStream or null
  const [controlArmed, setControlArmed] = useState(false);
  const [controlSecondsLeft, setControlSecondsLeft] = useState(0);
  const remoteScreenRef = useRef(null);
  const controlLeaseRef = useRef(createControlLeaseTracker());
  // The user has the live view open (between startScreen and stopScreen). The PC
  // tears the stream down whenever the link drops, so a reconnect restarts it.
  const wantScreenRef = useRef(false);
  const startScreenRef = useRef(null);

  const clearControlLease = useCallback(() => {
    controlLeaseRef.current.clear();
    setControlArmed(false);
    setControlSecondsLeft(0);
  }, []);

  useEffect(() => {
    if (!controlArmed) return undefined;
    const tick = () => {
      const remaining = controlLeaseRef.current.remainingSeconds;
      if (remaining == null) return;
      setControlSecondsLeft(remaining);
      if (remaining === 0) clearControlLease();
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [controlArmed, clearControlLease]);

  const nextControlLeaseEnvelope = useCallback(() => {
    const envelope = controlLeaseRef.current.nextEnvelope();
    if (!envelope) return envelope;
    // The host binds every armed-control lease to the screen session that
    // armed it (main.py's handle_disarm_control/_remote_control_error) and
    // rejects disarm/remote_input messages that don't echo it back.
    const screen = remoteScreenRef.current;
    return {
      ...envelope,
      ...(screen?.sessionId ? { screen_session_id: screen.sessionId } : {}),
      ...(screen?.taskId ? { task_id: screen.taskId } : {}),
    };
  }, []);

  // A new pairing starts from idle — reset during render, not in the effect below.
  const [pcStateFor, setPcStateFor] = useState(pcConfig);
  if (pcConfig !== pcStateFor) {
    setPcStateFor(pcConfig);
    setPcState("idle");
  }

  useEffect(() => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (!pcConfigured) return undefined;
    const pc = new RemotePC({
      host: pcConfig.host,
      altHost: pcConfig.altHost,
      port: pcConfig.port,
      secure: pcConfig.secure,
      hostId: pcConfig.hostId,
      hostFingerprint: pcConfig.hostFingerprint,
      hostPublicKey: pcConfig.hostPublicKey,
      pairingChallengeId: pcConfig.pairingChallengeId,
      pin: pcPinRef.current,
      deviceName: pcConfig.deviceName,
      onPeerInfo: (info) => setPcVersion(info.appVersion),
      onWakeTargets: (targets) => {
        if (JSON.stringify(targets) === JSON.stringify(pcWakeRef.current)) return;
        pcWakeRef.current = targets;
        writeJson(kv, PC_WAKE_KEY, targets);
      },
      onStateChange: (s) => {
        setPcState(s);
        if (s !== "online") {
          memorySyncExchangeRef.current.reset();
          gestureRequestsRef.current.close();
          setPcVersion("");
          clearControlLease();
          if (wantScreenRef.current && s === "offline") {
            setScreenState("connecting");
            setScreenDetail("Lost the link to your PC — reconnecting…");
          }
        } else {
          pcPinRef.current = "";
          // The original React promise does not survive Activity/WebView death,
          // but the accepted host task does. Restore each opaque subscription and
          // request its current status; replay starts strictly after our cursor.
          // Defer one microtask because RemotePC emits `online` immediately before
          // it sends protocol.hello. The hello must bind the stable device identity
          // before the host authorizes any restored subscription.
          queueMicrotask(() => {
            if (pcRef.current !== pc || !pc.isOnline) return;
            void syncMemoryRef.current?.();
            // Reached over its home address, not Tailscale: the phone is home.
            if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(pc.activeHost || "")) {
              markHomeNetwork();
            }
            for (const { taskId, lastSeq } of loadKnownRemoteTaskCursors()) {
              pc.signal("task.subscribe", { task_id: taskId, resume_after_seq: lastSeq });
              pc.signal("task.status", { task_id: taskId });
            }
            if (wantScreenRef.current) void startScreenRef.current?.();
          });
        }
      },
      onEvent: (ev) => {
        const e = ev.event;
        if (e === "gesture_result") {
          gestureRequestsRef.current.receive(ev.data);
          return;
        }
        if (e === "memory.synced") void memorySyncedRef.current?.(ev.data);
        if (e === "phone.command") void pcCommandRef.current?.(ev.data);
        if (
          [
            "task.accepted",
            "task.status",
            "task.event",
            "task.cancelled",
            "approval.challenge",
            "approval.resolved",
            "clarification.challenge",
            "clarification.resolved",
          ].includes(e)
        ) {
          rememberRemoteTaskCursor(ev.taskId, ev.seq);
          setAgentTasks((prev) => reduceRemoteTaskEvent(prev, ev));
        }
        if (e === "task.snapshot") {
          const rows = Array.isArray(ev.data?.tasks) ? ev.data.tasks : [];
          const cursors = new Map(
            loadKnownRemoteTaskCursors().map(({ taskId, lastSeq }) => [taskId, lastSeq]),
          );
          setAgentTasks((prev) => reduceRemoteTaskSnapshot(prev, ev));
          for (const row of rows) {
            const taskId = row?.task_id || row?.taskId || row?.id;
            if (!taskId) continue;
            pc.signal("task.subscribe", {
              task_id: taskId,
              resume_after_seq: cursors.get(taskId) || 0,
            });
          }
        }
        if (e === "task.event" && ev.data && typeof ev.data === "object") {
          const kind = String(ev.data.kind || "").toLowerCase();
          const payload =
            ev.data.payload && typeof ev.data.payload === "object" ? ev.data.payload : {};
          if (kind === "approval.challenge") {
            setPermissionRequest({
              ...payload,
              id: payload.step_id,
              approvalId: payload.approval_id || payload.challenge_id,
              taskId: ev.taskId,
              description:
                payload.description ||
                payload.consequence ||
                payload.reason ||
                "perform a consequential action",
            });
          } else if (kind === "approval.resolved") {
            setPermissionRequest(null);
          } else if (kind === "clarification.challenge") {
            setClarifyRequest({
              ...payload,
              id: payload.prompt_id || payload.id || payload.request_id || ev.taskId,
              taskId: ev.taskId,
              question:
                payload.question || payload.reason || "Aura needs more information to continue.",
            });
          } else if (kind === "clarification.resolved") {
            setClarifyRequest(null);
          }
        }
        if (typeof e === "string" && e.startsWith("agent_")) {
          setAgentTasks((prev) =>
            reduceTaskCenterAgentEvent(prev, ev, { imageSrc: agentImageSrc }),
          );
          // The task ended → clear any dialog the PC left up.
          if (e === "agent_task_end") {
            setPermissionRequest(null);
            setClarifyRequest(null);
          }
        } else if (e === "approval.challenge") {
          const data = ev.data && typeof ev.data === "object" ? ev.data : {};
          setPermissionRequest({
            ...data,
            id: data.step_id,
            approvalId: data.approval_id || data.challenge_id,
            taskId: ev.taskId,
            description:
              data.description ||
              data.consequence ||
              data.reason ||
              "perform a consequential action",
          });
        } else if (e === "approval.resolved") {
          setPermissionRequest(null);
        } else if (e === "clarification.challenge") {
          const data = ev.data && typeof ev.data === "object" ? ev.data : {};
          setClarifyRequest({
            ...data,
            id: data.prompt_id || data.id || data.request_id || ev.taskId,
            taskId: ev.taskId,
            question: data.question || data.reason || "Aura needs more information to continue.",
          });
        } else if (e === "clarification.resolved") {
          setClarifyRequest(null);
        } else if (e === "permission_request") {
          // Legacy prompts are not bound to an exact signed task/step/digest and
          // therefore cannot become an actionable approval dialog.
          setPermissionRequest(null);
        } else if (e === "clarify_request") {
          setClarifyRequest(ev.data || null);
        } else if (e === "remote_task_settled") {
          // Synthetic event from RemotePC when a task ends ANY way (incl. timeouts) —
          // tidy up dialogs the PC never got to dismiss.
          setPermissionRequest(null);
          setClarifyRequest(null);
        } else if (e === "webrtc_answer" || e === "webrtc_ice") {
          // WebRTC signalling for the live-view PeerConnection → hand to RemoteScreen.
          void remoteScreenRef.current?.onSignal(e, ev.data);
        } else if (e === "control_state") {
          // The PC's arm/disarm state — direct input is only allowed while armed.
          const d = ev.data || {};
          const leaseId = d.lease_id || d.leaseId;
          if (!d.armed) {
            clearControlLease();
          } else if (leaseId) {
            controlLeaseRef.current.acquire(leaseId, d.seconds_left);
            setControlArmed(true);
            setControlSecondsLeft(Number(d.seconds_left) || 0);
          } else if (controlLeaseRef.current.leaseId) {
            setControlArmed(true);
            setControlSecondsLeft(Number(d.seconds_left) || 0);
          }
        } else if (e === "remote_input_ack") {
          // A direct-input result. Surface only failures (e.g. "not armed") so the
          // user isn't spammed on every successful click.
          const d = ev.data || {};
          const action = String(d.action || "").toLowerCase();
          const leaseId = d.lease_id || d.leaseId;
          if ((action === "arm" || action === "arm_control") && d.ok !== false && leaseId) {
            controlLeaseRef.current.acquire(leaseId, d.seconds_left);
            setControlArmed(true);
            if (d.seconds_left != null) setControlSecondsLeft(Number(d.seconds_left) || 0);
          } else if (
            d.ok === false ||
            action === "disarm" ||
            action === "disarm_control" ||
            action === "stop" ||
            action === "release"
          ) {
            clearControlLease();
          }
          if (d.ok === false && d.message) pushWarning(d.message);
        } else if (e === "warning" && typeof ev.data === "string") {
          pushWarning(ev.data);
        } else if (e === "webrtc_error") {
          // The PC rejected screen/ICE/stop signalling (stale session, no lease,
          // etc.) — previously silent; surface it and stop spinning on "connecting".
          const d = ev.data || {};
          if (d.message) pushWarning(d.message);
          setScreenState((prev) => (prev === "idle" || prev === "closed" ? prev : "failed"));
          clearControlLease();
        }
      },
    });
    pcRef.current = pc;
    pc.connect();
    return () => {
      pc.close();
      gestureRequestsRef.current.close();
      clearControlLease();
      if (pcRef.current === pc) pcRef.current = null;
    };
  }, [pcConfig, pcConfigured, pushWarning, clearControlLease]);

  // Android freezes the WebView in the background, and the reconnect backoff (up to
  // 15s) freezes with it — so coming back to the app, or the network coming back,
  // redials NOW. A real network switch (Wi-Fi ↔ cellular) also leaves the old socket
  // half-open, so that drops it outright. navigator.connection fires "change" on
  // every bandwidth estimate too; only a change of network TYPE counts.
  useEffect(() => {
    const conn = typeof navigator !== "undefined" ? navigator.connection : undefined;
    let lastType = conn?.type;
    const onVisible = () => {
      if (document.visibilityState === "visible") pcRef.current?.nudge();
    };
    const onOnline = () => pcRef.current?.nudge(true);
    const onConnChange = () => {
      if (conn.type === lastType) return;
      lastType = conn.type;
      pcRef.current?.nudge(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    conn?.addEventListener?.("change", onConnChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      conn?.removeEventListener?.("change", onConnChange);
    };
  }, []);

  // ── Fingerprint gate for PC control (security audit — Part A) ──────────────
  // Sending a task to the PC or arming direct mouse/keyboard control are the phone's
  // most powerful actions, so require the device fingerprint first — a borrowed or
  // unlocked phone then still can't drive the PC. Graceful by design: if no
  // fingerprint/lock is enrolled, or the plugin isn't present (web/desktop build),
  // it returns true rather than locking the user out. A cancelled/failed prompt
  // returns false (action denied).
  const requireBiometric = useCallback(async (reason) => {
    try {
      // No fingerprint/lock enrolled → graceful bypass (don't lock the user out).
      if (!(await checkStatus())?.isAvailable) return false;
    } catch {
      return false;
    }
    try {
      await authenticate(reason, {
        allowDeviceCredential: true, // fall back to the phone's PIN/pattern
        title: "Verify it's you",
        confirmationRequired: false,
      });
      return true; // resolved = authenticated
    } catch {
      return false; // cancelled or failed → deny the action
    }
  }, []);

  // Single chokepoint for "send a task to the PC": both the brain's pc_task tool and
  // the manual PC-command mode go through here for fresh passkey entry and the
  // fingerprint check. The laptop independently enforces the passkey.
  const runPcTask = useCallback(
    async (goal, kind = "browser", activity) => {
      const pc = pcRef.current;
      if (!pc) return { ok: false, summary: "No PC is paired yet, sir." };
      activity?.onApproval(true);
      const entry = { passkey: await pcPasskeyGateRef.current.request(goal) };
      if (entry.passkey === null)
        return {
          ok: false,
          error: "cancelled",
          summary: "The PC task was cancelled. Nothing was sent.",
        };
      try {
        if (!(await requireBiometric("Confirm it's you to run a task on your PC"))) {
          // Keep the location explicit: approval happens on this phone.
          return {
            ok: false,
            summary:
              "Nothing was sent to the PC: the fingerprint check on this phone was cancelled. " +
              "Ask again and touch the phone's sensor when it asks, sir.",
          };
        }
        if (pcRef.current !== pc || phoneTaskStopRef.current) {
          return {
            ok: false,
            error: "cancelled",
            summary: "The PC task was cancelled. Nothing was sent.",
          };
        }
        activity?.onApproval(false);
        const result = pc.runTask(goal, kind, entry.passkey, activity?.onProgress);
        entry.passkey = null;
        return await result;
      } finally {
        entry.passkey = null;
      }
    },
    [requireBiometric],
  );

  // A stable handle for the brain: null when no PC is paired (so `pc_task` isn't
  // even advertised), else delegates to the live RemotePC instance. dispatch passes
  // kind ("browser"|"computer") as the 2nd arg — thread it through so a desktop task
  // ("open notepad") actually runs on the desktop instead of being forced into the
  // browser autopilot (which then Google-searches "online notepad" and fails).
  const remote = useMemo(() => {
    if (!pcConfigured) return null;
    return {
      runTask: (goal, kind, activity) => runPcTask(goal, kind, activity),
      wake: () =>
        pcRef.current
          ? pcRef.current.wake(pcWakeRef.current, wolSend)
          : Promise.resolve({ ok: false, summary: "The PC link isn't running." }),
    };
  }, [pcConfigured, runPcTask]);

  // Optional TURN relay from the pairing config → ICE servers for internet use.
  const iceServers = useMemo(() => [], []);

  // Start the live screen: a fresh RemoteScreen whose signalling rides pcRef's socket.
  const startScreen = useCallback(async () => {
    if (!pcRef.current?.isOnline) {
      pushWarning("Pair and connect to your PC first, sir.");
      return;
    }
    try {
      await remoteScreenRef.current?.close(false);
    } catch {
      /* ignore */
    }
    setScreenStream(null);
    setScreenDetail("");
    // Match the stream weight to the path. A LAN link (private 192.168/10/172.16-31
    // IP) has the headroom for a smooth stream; a Tailscale/remote hop (100.64/10
    // CGNAT, a public IP, or a hostname) has far less uplink+jitter budget, and a
    // heavy stream over it is exactly what makes the video flicker (packet loss →
    // corrupt VP8 inter-frames) — visible ONLY off-LAN, which is the report. A
    // lighter stream keeps the picture stable there.
    //
    // Resolution is capped lower than before (1280/1000, not 1600/1200): software VP8
    // encode cost scales with pixel count, so a smaller frame is the cheapest way to
    // cut glass-to-glass latency for interactive control. fps is nudged up slightly
    // for a more responsive feel — the wall-clock pts fix (webrtc_screen.py) drops
    // frames under load instead of letting latency pile up, so a higher target is safe.
    const host = pcRef.current?.activeHost || "";
    const onLan = isPrivateLanHost(host);
    const quality = onLan ? { fps: 15, maxSide: 1280 } : { fps: 12, maxSide: 1000 };
    const screen = new RemoteScreen({
      signaller: { signal: (type, data) => pcRef.current?.signal(type, data) ?? false },
      iceServers,
      fps: quality.fps,
      maxSide: quality.maxSide,
      onStream: setScreenStream,
      onState: (next) => {
        setScreenState(next);
        if (next === "failed" || next === "closed") {
          clearControlLease();
          setScreenStream(null);
        }
      },
      onDetail: setScreenDetail,
    });
    remoteScreenRef.current = screen;
    wantScreenRef.current = true;
    try {
      await screen.start();
    } catch (err) {
      pushWarning("Couldn't start the screen: " + (err?.message || err));
      setScreenState("failed");
    }
  }, [iceServers, pushWarning, clearControlLease]);
  useEffect(() => {
    startScreenRef.current = startScreen;
  }, [startScreen]);

  const stopScreen = useCallback(async () => {
    wantScreenRef.current = false;
    const lease = nextControlLeaseEnvelope();
    if (lease) pcRef.current?.signal("disarm_control", lease);
    clearControlLease();
    try {
      await remoteScreenRef.current?.close(true);
    } catch {
      /* ignore */
    }
    remoteScreenRef.current = null;
    setScreenStream(null);
    setScreenDetail("");
    setScreenState("idle");
  }, [clearControlLease, nextControlLeaseEnvelope]);

  // Open/close the PC's bounded control window (its arm() consent) from the phone.
  const armControl = useCallback(
    async (minutes) => {
      const screen = remoteScreenRef.current;
      if (!screen?.sessionId) {
        pushWarning("Start viewing your PC's screen before arming control, sir.");
        return;
      }
      if (!(await requireBiometric("Confirm it's you to control your PC"))) {
        pushWarning("I need your fingerprint to control your PC, sir.");
        return;
      }
      clearControlLease();
      pcRef.current?.signal("arm_control", {
        ...(minutes ? { minutes } : {}),
        screen_session_id: screen.sessionId,
        ...(screen.taskId ? { task_id: screen.taskId } : {}),
      });
    },
    [requireBiometric, pushWarning, clearControlLease],
  );
  const disarmControl = useCallback(() => {
    const lease = nextControlLeaseEnvelope();
    pcRef.current?.signal("disarm_control", lease || {});
    clearControlLease();
  }, [clearControlLease, nextControlLeaseEnvelope]);

  const gesturePcAction = useCallback(
    (action) => {
      const lease = nextControlLeaseEnvelope();
      if (!lease || !pcRef.current?.isOnline)
        return Promise.resolve({
          ok: false,
          summary: "Open the PC live view and arm control before using PC gestures.",
        });
      return gestureRequestsRef.current.request(
        (data) => pcRef.current?.signal("gesture_action", { ...data, ...lease }) || false,
        action,
      );
    },
    [nextControlLeaseEnvelope],
  );

  // Emergency stop for the remote-desktop view: halts the PC's hands NOW — disarms
  // direct touch control AND breaks any running pc_task/autopilot loop at its next
  // step (mirrors the desktop HUD's own "STOP CONTROL" button, handle_stop_control
  // in main.py). Clears controlArmed locally right away so the UI updates instantly
  // instead of waiting on the control_state round-trip.
  const stopRemoteControl = useCallback(() => {
    pcPasskeyGateRef.current.respond(null);
    const lease = nextControlLeaseEnvelope();
    // Cancel the in-flight PC task too — stop_control alone only disarms direct
    // input; a running browser/autopilot task (incl. live-view command-mode tasks,
    // which aren't in agentTasks) needs the correlated task.cancel to actually stop.
    // Disarm locally straight away — that part is ours and can't fail.
    clearControlLease();
    // Wait for the envelopes to actually reach the socket before claiming the PC was
    // told. These used to be fire-and-forget `send()`s that returned true the moment
    // they were queued, so a dropped native signing callback left the user reading
    // "hard stop sent" while the PC carried on running the task.
    const pc = pcRef.current;
    Promise.all([
      pc?.cancelTaskConfirmed("user_stop") ?? Promise.resolve(false),
      pc?.signalConfirmed("stop_control", lease || {}) ?? Promise.resolve(false),
    ]).then(([cancelled, disarmed]) => {
      pushWarning(
        cancelled || disarmed
          ? "Hard stop sent to your PC, sir — halting any running task and disarming control."
          : "I couldn't reach your PC to stop it, sir — the link looks down. Check it's on and paired.",
      );
    });
  }, [pushWarning, clearControlLease, nextControlLeaseEnvelope]);

  const stopPhoneTask = useCallback(() => {
    requestPhoneStop();
    const tasks = agentTasksRef.current.filter(
      (task) =>
        (task.kind === "phone" || task.kind === "tv") && !TERMINAL_TASK_STATES.has(task.status),
    );
    setAgentTasks((prev) => tasks.reduce((next, task) => markTaskStopping(next, task.id), prev));
    const nativeIds = [...new Set(tasks.map((task) => task.nativeTaskId).filter(Boolean))];
    void Promise.all(nativeIds.map((taskId) => journaledPhone.cancelTask?.(taskId)));
  }, [journaledPhone, requestPhoneStop]);

  const stopTask = useCallback(
    (id) => {
      if (id.startsWith("workflow:")) {
        let pendingTool;
        try {
          const journal = new WorkflowJournal();
          const workflowId = id.slice("workflow:".length);
          pendingTool = journal.list().find((run) => run.id === workflowId)?.pending?.tool;
          if (!journal.requestStop(workflowId)) return;
        } catch {
          pushWarning(
            "Workflow storage could not record STOP. Stopping active executors directly.",
          );
        }
        requestPhoneStop();
        if (pendingTool === "phone_task" || pendingTool === "tv_control") stopPhoneTask();
        if (pendingTool === "pc_task") {
          pcRef.current?.cancelTask("user_cancelled");
          const lease = nextControlLeaseEnvelope();
          pcRef.current?.signal("stop_control", lease || {});
          clearControlLease();
        }
        return;
      }
      const task = agentTasksRef.current.find((item) => item.id === id || item.nativeTaskId === id);
      if (!task || TERMINAL_TASK_STATES.has(task.status)) return;
      if (task.kind === "phone" || task.kind === "tv" || task.source === "phone") {
        setAgentTasks((prev) => markTaskStopping(prev, task.id));
        requestPhoneStop();
        if (task.nativeTaskId) void journaledPhone.cancelTask?.(task.nativeTaskId);
        return;
      }
      // RemotePC serializes one accepted PC task at a time. cancelTask sends the
      // correlated durable task.cancel; stop_control additionally revokes any
      // outstanding direct-input lease on the host.
      const sent =
        pcRef.current?.cancelTask("user_cancelled") ||
        pcRef.current?.signal("task.cancel", {
          task_id: task.id,
          reason: "user_cancelled",
        });
      if (sent) setAgentTasks((prev) => markTaskStopping(prev, task.id));
      else pushWarning("That PC task is still reconnecting; STOP could not reach the host yet.");
      const lease = nextControlLeaseEnvelope();
      pcRef.current?.signal("stop_control", lease || {});
      clearControlLease();
    },
    [
      journaledPhone,
      requestPhoneStop,
      stopPhoneTask,
      clearControlLease,
      nextControlLeaseEnvelope,
      pushWarning,
    ],
  );

  const stopAllTasks = useCallback(() => {
    pcPasskeyGateRef.current.respond(null);
    const journal = new WorkflowJournal();
    try {
      for (const run of journal.list()) journal.requestStop(run.id);
    } catch {
      pushWarning("Workflow storage could not record STOP. Stopping active executors directly.");
    }
    requestPhoneStop();
    const active = agentTasksRef.current.filter((task) => !TERMINAL_TASK_STATES.has(task.status));
    const phoneTasks = active.filter(
      (task) => task.kind === "phone" || task.kind === "tv" || task.source === "phone",
    );
    setAgentTasks((prev) =>
      phoneTasks.reduce((next, task) => markTaskStopping(next, task.id), prev),
    );
    const nativeIds = [...new Set(active.map((task) => task.nativeTaskId).filter(Boolean))];
    void Promise.all(nativeIds.map((taskId) => journaledPhone.cancelTask?.(taskId)));
    let cancelledPc = pcRef.current?.cancelTask("global_stop") || false;
    const stoppedPcIds = [];
    for (const task of active.filter((item) => item.source === "pc")) {
      const sent = pcRef.current?.signal("task.cancel", {
        task_id: task.id,
        reason: "global_stop",
      });
      if (sent) {
        cancelledPc = true;
        stoppedPcIds.push(task.id);
      }
    }
    if (stoppedPcIds.length) {
      setAgentTasks((prev) =>
        stoppedPcIds.reduce((next, taskId) => markTaskStopping(next, taskId), prev),
      );
    }
    const lease = nextControlLeaseEnvelope();
    const releasedPc = pcRef.current?.signal("stop_control", lease || {}) || false;
    clearControlLease();
    if (active.length || cancelledPc || releasedPc) {
      pushWarning(
        "Global STOP requested: native phone leases invalidated and the PC control lease released.",
      );
    }
  }, [journaledPhone, pushWarning, requestPhoneStop, clearControlLease, nextControlLeaseEnvelope]);

  // One direct input event from the live-view canvas (guarded server-side by arm()).
  // Drag moves arrive every 40ms, but each signed envelope costs a Keystore
  // signature plus a counter commit on the phone — often longer than that — so a
  // long drag queued moves faster than they could be signed and the PC cursor
  // trailed ever further behind the finger. Keep ONE move in flight and send only
  // the newest; any other action supersedes a waiting move (it carries its own x/y).
  const moveSlotRef = useRef({ busy: false, next: null });
  const sendRemoteInput = useCallback(
    (input) => {
      if (!input?.action) return false;
      const slot = moveSlotRef.current;
      if (input.action !== "move") {
        slot.next = null;
        const lease = nextControlLeaseEnvelope();
        if (!lease) return false;
        return pcRef.current?.signal("remote_input", { ...input, ...lease }) || false;
      }
      if (slot.busy) {
        slot.next = input;
        return true;
      }
      const pump = (move) => {
        const lease = nextControlLeaseEnvelope();
        const sent = lease && pcRef.current?.signalConfirmed("remote_input", { ...move, ...lease });
        if (!sent) {
          slot.busy = false;
          slot.next = null;
          return false;
        }
        slot.busy = true;
        sent.finally(() => {
          const next = slot.next;
          slot.next = null;
          if (next) pump(next);
          else slot.busy = false;
        });
        return true;
      };
      return pump(input);
    },
    [nextControlLeaseEnvelope],
  );

  const storedRef = useRef(stored);
  useEffect(() => {
    storedRef.current = stored;
  }, [stored]);

  // The brain uses a config getter so it always reads the latest credentials without needing recreation.
  const brainRef = useRef(null);
  useEffect(() => {
    brainRef.current = createBrain({
      getConfig: () => toBrainConfig(storedRef.current),
      platform: taskPlatform,
      memory: memoryRef.current,
      remote,
      tv,
      onAgentEvent,
      onUiCommand: emitUiCommand,
      onFallback: logModelFallback,
      shouldStopPhoneTask: () => phoneTaskStopRef.current,
      authorizePhoneAction,
      onDispatched,
    });
  }, [remote, tv, onAgentEvent, emitUiCommand, taskPlatform, authorizePhoneAction, onDispatched]);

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
      storage_dir: "device",
      model_override: stored.model || "",
      // The provider the user scoped routing to ("auto" or an id). Resolved, not
      // raw: a provider whose key was removed reads back as auto.
      provider_mode: cfg.providerScope || "auto",
      wake_word: stored.wakeWord !== false,
      wake_sensitivity: normalizeWakeSensitivity(stored.wakeSensitivity),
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
    };
  }, [hasKey, secretsReady, stored, availableModels, routing, waAccess, pcVersion]);

  // While the Remote Desktop live view is open, every command (typed OR spoken)
  // is meant for the PC on screen — so it goes STRAIGHT to the desktop's own
  // JARVIS as a task, bypassing the phone brain's routing entirely. The phone
  // LLM deciding whether to forward was exactly how "open Windows Explorer"
  // got a "web-based tasks only" refusal: the desktop can do it, the phone
  // model just never handed it over. A mode flag, not a prop, so the mic
  // transcription path routes identically to the text bar.
  const pcCommandModeRef = useRef(false);
  const setPcCommandMode = useCallback((on) => {
    pcCommandModeRef.current = Boolean(on);
  }, []);

  // The core: send a user turn to the in-app brain and append its reply.
  const busyRef = useRef(false);
  // True once the user has actively used JARVIS this run (not just the auto-greeting)
  // — used to gate the one-time "draw over other apps" permission prompt so it never
  // fires on the launch greeting, only after a real interaction.
  const userInteractedRef = useRef(false);
  const micRef = useRef(null); // MicRecorder (push-to-talk)
  const listeningRef = useRef(false);
  const listenGenerationRef = useRef(0);
  const listenStartingRef = useRef(false);
  // Hard ceiling on one push-to-talk recording (see startListen).
  const listenTimerRef = useRef(undefined);
  const finishListenRef = useRef(null);
  // The agent row (brain/agents.ts): the picked agent gets what the user types or says
  // while agent mode is on. Not saved — a restart is back on Auto. Composed turns (a
  // routine run, a photo, a shared link: the ones with a `display`) stay with Auto.
  const [activeAgent, setActiveAgent] = useState("auto");
  const activeAgentRef = useRef("auto");

  // `display` is what the user's bubble shows when it isn't what the brain gets — a
  // routine run sends its steps but reads "Run bedtime". It's saved with the turn.
  // `photo` is a JPEG data URL the user attached (see sendUpload). `action` is an already
  // decided tool call (a shared link): it goes to dispatch with no model turn.
  // The last few requests' timings (brain/turnTiming.ts), shown in the Tasks sheet.
  const [turnTimings, setTurnTimings] = useState([]);
  const voiceMarksRef = useRef(null);
  // The home bar's "Search the web": it applies to the next request, typed or spoken, and
  // then switches itself off. The brain is asked in so many words (which also offers it
  // web_search); the user's bubble shows only what they said.
  const [searchNext, setSearchNextState] = useState(false);
  const searchNextRef = useRef(false);
  const setSearchNext = useCallback((on) => {
    searchNextRef.current = Boolean(on);
    setSearchNextState(Boolean(on));
  }, []);
  const sendMessage = useCallback(
    async (text, display, photo, targetPc = false, action, file) => {
      let t = (text || "").trim();
      const voice = voiceMarksRef.current;
      voiceMarksRef.current = null;
      if (!t || busyRef.current || !brainRef.current) return;
      // Only a plain request: a routine run, a photo or a shared link has its own display.
      if (searchNextRef.current && !display && !action) {
        display = t;
        t = `Search the web for this: ${t}`;
        setSearchNext(false);
      }
      const sentAt = Date.now();
      phoneTaskStopRef.current = false;
      userInteractedRef.current = true;
      busyRef.current = true;
      setStatus("thinking");
      const onPc = !action && (targetPc || pcCommandModeRef.current);
      const spec =
        action || (onPc ? { type: "pc_task", goal: t, kind: "auto", picked: true } : null);
      // History keeps that a file was attached, never what it said (attachments.ts).
      const chat = await beginChat(
        file ? `${t} [file attached: ${file.name}]` : t,
        display || (onPc ? `💻 On your PC: ${t}` : undefined),
        photo,
      );
      let spoken;
      try {
        if (spec) {
          const result = await brainRef.current.executeAction(spec, chat.request);
          spoken = result.summary || "No confirmation came back.";
        } else
          spoken = await brainRef.current.ask(
            t,
            display,
            photo ? [photo.slice(photo.indexOf(",") + 1)] : undefined,
            storedRef.current.agentMode === true && !display ? activeAgentRef.current : "auto",
            { ...chat.request, ...(voice ? { spoken: true } : {}), ...(file ? { file } : {}) },
          );
        await chat.finish(spoken);
      } catch (err) {
        spoken = publicChatError(err);
        await chat.finish(spoken);
      }
      const answeredAt = Date.now();
      const speaks = !mutedRef.current && Boolean(spoken);
      try {
        // The request's own journal run carries its model/tool/review split.
        const run = new WorkflowJournal()
          .list()
          .filter((r) => (r.metrics?.started_at_ms ?? 0) >= sentAt)
          .sort((a, b) => a.metrics.started_at_ms - b.metrics.started_at_ms)[0];
        const line = timingLine(
          { ...voice, text: t, sentAt, answeredAt, speakingAt: speaks ? Date.now() : undefined },
          run?.metrics,
        );
        setTurnTimings((prev) => [...prev, line].slice(-8));
      } catch {
        /* Timing is diagnostics only. */
      }
      try {
        if (speaks) {
          setStatus("speaking");
          await webSpeechTTS.speak(spoken);
        }
      } finally {
        busyRef.current = false;
        setStatus("idle");
      }
    },
    [beginChat, setSearchNext],
  );

  const checkWorkflowTask = useCallback(async (task) => {
    if (busyRef.current || !brainRef.current)
      throw new Error("Wait for the current task to finish.");
    busyRef.current = true;
    try {
      return await brainRef.current.checkWorkflow(task.workflowId);
    } finally {
      busyRef.current = false;
    }
  }, []);

  const resumeWorkflowTask = useCallback(
    async (task, token) => {
      if (busyRef.current || !brainRef.current)
        throw new Error("Wait for the current task to finish.");
      busyRef.current = true;
      phoneTaskStopRef.current = false;
      setStatus("thinking");
      const chat = await beginChat(`Continue saved task: ${task.goal}`);
      try {
        const reply = await brainRef.current.resumeWorkflow(task.workflowId, token, chat.request);
        await chat.finish(reply);
        return reply;
      } catch (error) {
        await chat.finish(publicChatError(error));
        throw new Error(publicChatError(error), { cause: error });
      } finally {
        busyRef.current = false;
        setStatus("idle");
      }
    },
    [beginChat],
  );

  // ── Commands from the paired PC (desktop phone_link.py) ────────────────────────
  // "Set an alarm on my phone", said at the PC or sent to it on WhatsApp — maybe from
  // someone else's phone the user allowed. The link already proved it's the paired PC
  // (pc.ts verifies every host message). It runs as a turn limited to FROM_PC_TOOLS and
  // is shown in the chat; the answer goes back on the same link, `ok` from the tools'
  // own results. Not spoken: nobody may be holding the phone.
  const pcCommandsSeenRef = useRef(new Set());
  const runPcCommand = useCallback(
    async (data) => {
      const pc = pcRef.current;
      const id = typeof data?.id === "string" ? data.id.slice(0, 64) : "";
      const text = typeof data?.text === "string" ? data.text.trim().slice(0, 500) : "";
      if (!pc || !id || !text || pcCommandsSeenRef.current.has(id)) return;
      pcCommandsSeenRef.current.add(id);
      const answer = (ok, reply) => void pc.signalConfirmed("phone.result", { id, ok, reply });
      if (storedRef.current?.pcCommands === false) {
        answer(
          false,
          "This phone is set not to take requests from the PC (Settings ▸ PC & WhatsApp).",
        );
        return;
      }
      // One turn at a time: give one in progress a little while to finish.
      const until = Date.now() + PC_COMMAND_WAIT_MS;
      while (busyRef.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (busyRef.current || !brainRef.current) {
        answer(false, "The phone is busy with another request — try again in a moment.");
        return;
      }
      busyRef.current = true;
      setStatus("thinking");
      const chat = await beginChat(text, `💻 From your PC: ${text}`, undefined, true);
      phoneTaskStopRef.current = false;
      let ok = false;
      let reply;
      try {
        const res = await brainRef.current.askFromPc(text, chat.request);
        ok = res.ok;
        reply = res.reply;
      } catch (err) {
        reply = publicChatError(err);
      } finally {
        busyRef.current = false;
        setStatus("idle");
      }
      await chat.finish(reply);
      answer(ok, reply);
    },
    [beginChat],
  );
  useEffect(() => {
    pcCommandRef.current = runPcCommand;
  }, [runPcCommand]);

  // ── WhatsApp on the phone (WhatsAppInbox.kt) ─────────────────────────────────
  // Commands from the contacts listed in Settings ▸ PC & WhatsApp, read off WhatsApp's
  // notifications. "When my PC is offline" leaves them to the PC while the link to it
  // is up (its own WhatsApp channel answers there). Each runs as a turn limited to
  // FROM_WHATSAPP_TOOLS, shown in the chat but not spoken, and the answer goes back
  // through the notification's reply button.
  const waMode = WA_MODES.has(stored.waMode) ? stored.waMode : "off";
  const waAllowed = typeof stored.waAllowed === "string" ? stored.waAllowed : "";
  useEffect(() => {
    if (!inTauri()) return;
    void whatsappConfig(waMode !== "off", waAllowed).then((r) => {
      if (r) setWaAccess(Boolean(r.access));
    });
  }, [waMode, waAllowed]);
  const pcStateRef = useRef(pcState);
  useEffect(() => {
    pcStateRef.current = pcState;
  }, [pcState]);
  const waModeRef = useRef(waMode);
  useEffect(() => {
    waModeRef.current = waMode;
  }, [waMode]);
  const runWhatsApp = useCallback(
    async (c) => {
      const decision = whatsappDecision(waModeRef.current, pcStateRef.current, c.at, Date.now());
      if (decision !== "run") {
        // "" leaves it for the PC's channel, which answers while the link is up.
        await whatsappReply(c.seq, decision === "stale" ? WA_ASLEEP_REPLY : "");
        return;
      }
      const until = Date.now() + PC_COMMAND_WAIT_MS;
      while (busyRef.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (busyRef.current || !brainRef.current) {
        await whatsappReply(
          c.seq,
          "I'm busy with something else right now — try again in a minute.",
        );
        return;
      }
      busyRef.current = true;
      setStatus("thinking");
      const chat = await beginChat(
        c.text,
        `💬 WhatsApp from ${c.sender}: ${c.text}`,
        undefined,
        true,
      );
      phoneTaskStopRef.current = false;
      let reply;
      try {
        const res = await brainRef.current.askFromWhatsApp(c.text, c.sender, chat.request);
        reply = res.reply;
      } catch (err) {
        reply = publicChatError(err);
      } finally {
        busyRef.current = false;
        setStatus("idle");
      }
      await chat.finish(reply);
      const sent = await whatsappReply(c.seq, reply);
      if (!sent.ok) pushWarning(`Couldn't answer ${c.sender} on WhatsApp: ${sent.summary}`);
    },
    [beginChat, pushWarning],
  );
  // Which commands are handled: the native queue restarts its seq with the process.
  const waCursorRef = useRef({ boot: 0, seq: 0 });
  useEffect(() => {
    if (waMode === "off" || !inTauri()) return undefined;
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const res = await pollWhatsapp(0);
        if (!res) return;
        setWaAccess(Boolean(res.access));
        if (res.boot !== waCursorRef.current.boot) waCursorRef.current = { boot: res.boot, seq: 0 };
        for (const c of res.commands || []) {
          if (c.seq <= waCursorRef.current.seq) continue;
          waCursorRef.current = { ...waCursorRef.current, seq: c.seq };
          await runWhatsApp(c);
        }
      } finally {
        running = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), WA_POLL_MS);
    return () => clearInterval(id);
  }, [waMode, runWhatsApp]);

  // A photo for JARVIS to look at, from the chat's attach button.
  // A photo, a PDF (read by Gemini) or a text file (read here). One place for the chat's
  // paperclip and the home bar's +.
  const sendUpload = useCallback(
    async (file, prompt) => {
      if (busyRef.current || !file) return;
      const kind = fileKind(file.name || "", file.type || "");
      if (kind === "pdf" || kind === "text") {
        if (kind === "pdf" && file.size > PDF_CAP) {
          pushWarning(`${file.name} is too big to read (the limit is 10 MB).`);
          return;
        }
        let attached;
        try {
          attached =
            kind === "pdf"
              ? { name: file.name, kind, data: await fileBase64(file) }
              : textFile(file.name, await file.text());
        } catch {
          pushWarning(`Couldn't open ${file.name || "that file"}.`);
          return;
        }
        const ask = prompt || "Summarise this file.";
        await sendMessage(
          ask,
          `📄 ${file.name}${prompt ? ` — ${prompt}` : ""}`,
          undefined,
          false,
          undefined,
          attached,
        );
        return;
      }
      if (kind !== "image") {
        pushWarning(
          "I can read photos, PDFs and text files (txt, md, csv, json), but not that kind of file.",
        );
        return;
      }
      let photo;
      try {
        photo = await shrinkToJpeg(file);
      } catch {
        pushWarning(
          /hei[cf]/i.test(file.type)
            ? "I can't open HEIC photos — pick a JPEG or PNG, or a screenshot of it."
            : `Couldn't open ${file.name || "that photo"}.`,
        );
        return;
      }
      await sendMessage(
        prompt || "What's in this photo?",
        prompt ? `📷 ${prompt}` : "📷 Photo",
        photo,
      );
    },
    [sendMessage, pushWarning],
  );

  // Timed routines. Fires from here because this is the only place a brain turn can
  // run; the trade-off is it only happens while the WebView is awake (see routines.ts).
  // While JARVIS is closed a native alarm posts a notification instead, and a tap on it
  // lands here too (each tap's seq handled once). Skips while a turn or recording is in
  // flight and retries on the next tick, so a due routine never talks over the user.
  // Waits for the Keystore keys and for a network: a cold start from the notification ticks
  // at once, and a keyless or offline turn would fail the routine and still count it as run.
  useEffect(() => syncRoutineAlarms(), []);
  const routineTapSeqRef = useRef(0);
  useEffect(() => {
    if (!secretsReady) return undefined;
    const idle = () =>
      document.visibilityState === "visible" &&
      !isOffline() &&
      !busyRef.current &&
      !listeningRef.current &&
      brainRef.current;
    const tick = async () => {
      if (!idle()) return;
      const tap = await pollRoutineTap();
      if (!idle()) return;
      let due;
      if (tap && tap.seq !== routineTapSeqRef.current) {
        routineTapSeqRef.current = tap.seq;
        due = tappedRoutine(tap.name, tap.date);
      }
      due ??= dueRoutines()[0];
      if (!due) return;
      markRoutineRan(due.name);
      void sendMessage(routineTurn(due), `Run ${due.name}`);
    };
    void tick();
    const id = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("online", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, [sendMessage, secretsReady]);

  // Share → JARVIS (ShareInbox.kt): a YouTube or Netflix link shared from another app
  // plays on the TV through dispatch, so the reply says what really happened. No model
  // turn: the rest of a share is another app's or web page's words, not the user's.
  // Polled (§5) whenever JARVIS comes forward — which a share makes it do — and every
  // few seconds while it's in front.
  const tvSetUp = Boolean(tvConfig);
  useEffect(() => {
    if (!secretsReady) return undefined;
    const tick = async () => {
      if (document.visibilityState !== "visible" || busyRef.current || !brainRef.current) return;
      const share = await pollShare();
      if (!share?.seq) return;
      const key = `${share.boot}:${share.seq}`;
      if (kv.get(SHARE_KEY) === key) return;
      kv.set(SHARE_KEY, key);
      const link = parseLink(share.text);
      if (!link) {
        pushWarning("Shared with JARVIS: only a YouTube or Netflix link can be played on the TV.");
      } else if (!tvSetUp) {
        pushWarning("Set up your TV under Remote PC & TV to play shared links on it.");
      } else {
        const url = linkUrl(link);
        void sendMessage(`Play this on the TV: ${url}`, `📺 ${url}`, undefined, false, {
          type: "tv_control",
          do: "cast",
          target: url,
        });
      }
    };
    void tick();
    const id = setInterval(tick, 5_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [sendMessage, secretsReady, pushWarning, tvSetUp]);

  // Quick-action buttons fire a command without echoing a user bubble. On mobile we
  // just treat it as a normal turn (the brain decides whether to act/answer).
  const sendCommand = useCallback(
    (text) => {
      void sendMessage(text);
    },
    [sendMessage],
  );

  // Persist a key/model from the (mobile) onboarding or Settings. Field names match
  // the desktop set_config path (groq_api_key / gemini_api_key) so the UI is shared.
  const sendConfig = useCallback(
    async (cfg) => {
      if (!cfg || typeof cfg !== "object") return false;
      const requestedSecrets = [
        ["vertexSaJson", "vertex_sa_json"],
        ["groqKey", "groq_api_key"],
        ["geminiKey", "gemini_api_key"],
        ["openrouterKey", "openrouter_api_key"],
        ["mistralKey", "mistral_api_key"],
        ["nvidiaKey", "nvidia_api_key"],
        ["tavilyKey", "tavily_api_key"],
      ]
        .filter(([, wireName]) => typeof cfg[wireName] === "string")
        .map(([name, wireName]) => [name, cfg[wireName].trim()]);
      if (requestedSecrets.length && inTauri() && !secretsReady) {
        pushWarning("Please wait for Android secure credential storage to finish loading.");
        return false;
      }

      const acceptedSecrets = Object.create(null);
      const failedSecrets = [];
      await Promise.all(
        requestedSecrets.map(async ([name, value]) => {
          if (!inTauri()) {
            acceptedSecrets[name] = value;
            return;
          }
          try {
            const response = value
              ? await nativeConfigSecretBridge.set(name, value)
              : await nativeConfigSecretBridge.delete(name);
            if (response?.ok === true) {
              acceptedSecrets[name] = value;
              delete pendingLegacyConfigSecrets[name];
            } else failedSecrets.push(name);
          } catch {
            failedSecrets.push(name);
          }
        }),
      );

      let wakeSensitivity;
      let sensitivityFailed = false;
      if (typeof cfg.wake_sensitivity === "number") {
        try {
          wakeSensitivity = normalizeWakeSensitivity(cfg.wake_sensitivity);
          await setWakeSensitivity(wakeSensitivity);
        } catch (error) {
          wakeSensitivity = undefined;
          sensitivityFailed = true;
          pushWarning(`Wake word: ${error?.message || String(error)}`);
        }
      }

      setStored((prev) => {
        const next = { ...prev };
        for (const name of CONFIG_SECRET_FIELDS) {
          if (!Object.prototype.hasOwnProperty.call(acceptedSecrets, name)) continue;
          if (acceptedSecrets[name]) next[name] = acceptedSecrets[name];
          else delete next[name];
        }
        if (typeof cfg.model_override === "string") next.model = cfg.model_override.trim();
        if (typeof cfg.pinned_location === "string")
          next.pinnedLocation = cfg.pinned_location.trim();
        if (typeof cfg.provider_mode === "string") next.providerMode = cfg.provider_mode.trim();
        if (typeof cfg.conversation_mode === "boolean")
          next.conversationMode = cfg.conversation_mode;
        if (typeof cfg.calendar_sync === "boolean") next.calendarSync = cfg.calendar_sync;
        if (typeof cfg.pc_commands === "boolean") next.pcCommands = cfg.pc_commands;
        if (typeof cfg.agent_mode === "boolean") next.agentMode = cfg.agent_mode;
        if (typeof cfg.ecosystem_beta === "boolean") next.ecosystemBeta = cfg.ecosystem_beta;
        if (cfg.update_channel === "stable" || cfg.update_channel === "beta")
          next.updateChannel = cfg.update_channel;
        if (WA_MODES.has(cfg.wa_mode)) next.waMode = cfg.wa_mode;
        if (typeof cfg.wa_allowed === "string") next.waAllowed = cfg.wa_allowed.slice(0, 1_000);
        if (typeof cfg.wake_word === "boolean") next.wakeWord = cfg.wake_word;
        if (wakeSensitivity !== undefined) next.wakeSensitivity = wakeSensitivity;
        if (typeof cfg.auto_switch_models === "boolean")
          next.autoSwitchModels = cfg.auto_switch_models;
        saveStored(next);
        return next;
      });
      if (Object.keys(acceptedSecrets).length) {
        // Saving keys is the user telling us they've fixed the cause — an escalated
        // bench from before must not keep a freshly-valid route out of rotation.
        quota.clear();
      }
      if (failedSecrets.length) {
        pushWarning(`Could not update secure credentials for: ${failedSecrets.join(", ")}.`);
      }
      return failedSecrets.length === 0 && !sensitivityFailed;
    },
    [pushWarning, secretsReady],
  );

  // Picking an agent turns agent mode on (the row only shows while it's on).
  const pickAgent = useCallback(
    (id) => {
      activeAgentRef.current = id;
      setActiveAgent(id);
      if (storedRef.current.agentMode !== true) void sendConfig({ agent_mode: true });
    },
    [sendConfig],
  );

  const resetConversation = useCallback(() => {
    void (async () => {
      const turns = await memoryRef.current.recentChatTurns();
      await memoryRef.current.clearConversation();
      await removeChatActivity(turns);
    })();
    setMessages([]);
  }, [removeChatActivity]);

  const listConversationsInner = async () => {
    const recents = await memoryRef.current.listRecents();
    setConversations(
      recents.map((r) => {
        const first = r.turns.find((t) => t.role === "user");
        return {
          id: r.id,
          title: r.title,
          saved_at: r.savedAt,
          preview: (first?.display ?? first?.content ?? "").slice(0, 80),
        };
      }),
    );
  };
  const newConversation = useCallback(async () => {
    await memoryRef.current.archiveConversation();
    setMessages([]);
    void listConversationsInner();
  }, []);

  const listConversations = useCallback(() => {
    void listConversationsInner();
  }, []);

  const openConversation = useCallback(
    async (id) => {
      const ok = await memoryRef.current.restoreRecent(id);
      if (!ok) return;
      const turns = memoryRef.current.readChatTurns();
      setMessages(restoreChat(turns));
    },
    [restoreChat],
  );

  const deleteConversation = useCallback(
    async (id) => {
      const turns = await memoryRef.current.loadRecent(id);
      await memoryRef.current.deleteRecent(id);
      await removeChatActivity(turns || []);
      void listConversationsInner();
    },
    [removeChatActivity],
  );

  const clearConversations = useCallback(async () => {
    const archives = await memoryRef.current.listRecents();
    await memoryRef.current.clearRecents();
    await removeChatActivity(archives.flatMap((r) => r.turns));
    setConversations([]);
  }, [removeChatActivity]);

  // ── Memory view (dock → MEMORY, or "open memory") ─────────────────────────────
  // One snapshot of everything stored: facts, playbooks, saved chats. Timestamps
  // are ms. Forget is exact — a fact by its full text, a playbook by its unique
  // name, a chat by id — so it can never take a look-alike with it.
  const [memory, setMemory] = useState(null);
  const listMemory = useCallback(async () => {
    const store = memoryRef.current;
    const [facts, recents] = await Promise.all([store.listFacts(), store.listRecents()]);
    setMemory({
      facts: facts.map((f) => ({ id: f.text, text: f.text, ts: f.ts })),
      playbooks: listPlaybooks().map((p) => ({
        id: p.workflowId,
        name: p.name,
        triggers: p.triggers,
        status: p.status,
        steps: p.steps,
        ts: p.savedAt,
      })),
      conversations: recents.map((r) => ({
        id: r.id,
        title: r.title,
        count: r.turns.length,
        ts: r.savedAt,
      })),
      now: Date.now(),
    });
  }, []);
  // ── One memory with the PC (brain/memory/sync.ts, desktop memory_sync.py) ─────
  // Sent when the link comes up, every minute while it's up, and just after a memory
  // or routine change; the PC answers with its own changes (memory.synced, below).
  const memorySyncExchangeRef = useRef(new MemorySyncExchange());
  const syncMemory = useCallback(async () => {
    const pc = pcRef.current;
    const hostId = pcConfig?.hostId;
    if (!pc?.isOnline || !hostId) return;
    const cur = readJson(kv, MEMORY_SYNC_KEY, {});
    const same = cur.host === hostId;
    const exchange = memorySyncExchangeRef.current;
    const request = exchange.begin(pc, hostId);
    if (!request) return;
    try {
      const changes = await localChanges(memoryRef.current, same ? cur.sent || 0 : 0);
      if (
        pcRef.current !== pc ||
        !(await pc.signalConfirmed("memory.sync", {
          request_id: request.id,
          since: same ? cur.pc || 0 : 0,
          ...changes,
        }))
      )
        exchange.discard(request);
    } catch {
      exchange.discard(request); // retry next tick without advancing either cursor
    }
  }, [pcConfig?.hostId]);
  const memorySynced = useCallback(
    async (data) => {
      const hostId = pcConfig?.hostId;
      const pc = pcRef.current;
      if (!pc || !hostId || !data) return;
      const cursor = memorySyncExchangeRef.current.acknowledge(pc, hostId, data);
      if (!cursor) return;
      const changed = await applyRemote(data, memoryRef.current, stored.vertexSaJson);
      if (pcRef.current !== pc) return;
      writeJson(kv, MEMORY_SYNC_KEY, {
        host: hostId,
        ...cursor,
      });
      if (changed) {
        await listMemory();
        syncRoutineAlarms();
      }
    },
    [pcConfig?.hostId, listMemory, stored.vertexSaJson],
  );
  useEffect(() => {
    syncMemoryRef.current = syncMemory;
    memorySyncedRef.current = memorySynced;
  }, [syncMemory, memorySynced]);
  useEffect(() => {
    const id = setInterval(() => void syncMemoryRef.current?.(), 60_000);
    return () => clearInterval(id);
  }, []);

  // The nightly memory digest (brain/memory/digest.ts): the first idle moment after
  // 03:00 that JARVIS is open, one call on the active model; new facts reach the PC
  // with the next memory sync.
  useEffect(() => {
    if (!secretsReady) return undefined;
    let running = false;
    const tick = async () => {
      if (running || !digestDue() || document.visibilityState !== "visible") return;
      if (busyRef.current || listeningRef.current) return;
      const cfg = toBrainConfig(storedRef.current);
      if (!configReady(cfg)) return;
      running = true;
      try {
        const provider = makeProvider(cfg);
        const complete = async (system, user) => {
          try {
            const r = await provider.chat(
              [
                { role: "system", content: system },
                { role: "user", content: user },
              ],
              [],
            );
            return r.text || "";
          } catch {
            return "";
          }
        };
        const res = await runDigest(
          memoryRef.current,
          complete,
          new Date(),
          cfg.vertexServiceAccountJson,
        );
        if (res.added.length) {
          await listMemory();
          void syncMemoryRef.current?.();
        }
      } catch (err) {
        console.error("[Digest] failed:", err);
      } finally {
        running = false;
      }
    };
    const id = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [secretsReady, listMemory]);

  const rememberFact = useCallback(
    async (text) => {
      const res = await memoryRef.current.remember(text, stored.vertexSaJson);
      if (!res.ok) pushWarning(res.summary);
      await listMemory();
    },
    [listMemory, pushWarning, stored.vertexSaJson],
  );
  const forgetMemory = useCallback(
    async (kind, id) => {
      let res = { ok: true };
      if (kind === "fact") res = await memoryRef.current.deleteFact(id);
      else if (kind === "playbook") {
        const hit = listPlaybooks().find((p) => p.workflowId === id);
        if (hit) res = removePlaybook(hit.name);
      } else if (kind === "conversation") {
        const turns = await memoryRef.current.loadRecent(id);
        await memoryRef.current.deleteRecent(id);
        await removeChatActivity(turns || []);
        void listConversationsInner();
      }
      if (!res.ok) pushWarning(res.summary);
      await listMemory();
    },
    [listMemory, pushWarning, removeChatActivity],
  );

  useEffect(() => {
    void listConversationsInner();
    // Hydrate the visible transcript from the active (unarchived) conversation's
    // persisted turns. The turns themselves always survived a restart (they back
    // the model's own context) — only the on-screen chat log was starting empty
    // every launch because nothing re-populated `messages` from them.
    let active = true;
    void (async () => {
      try {
        const turns = await memoryRef.current.recentChatTurns();
        if (active && turns.length)
          setMessages((prev) => (prev.length ? prev : restoreChat(turns)));
      } finally {
        if (active) setConversationHydrated(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [restoreChat]);
  const dismissWarning = useCallback(
    (id) => setWarnings((prev) => prev.filter((w) => w.id !== id)),
    [],
  );
  const setMute = useCallback((next) => {
    const v = Boolean(next);
    mutedRef.current = v;
    setMutedState(v);
    if (v) webSpeechTTS.stop(); // muting mid-sentence cuts current speech
  }, []);
  const stopSpeech = useCallback(() => {
    webSpeechTTS.stop();
    setStatus("idle");
  }, []);

  // Cross-app floating STOP: visible under the exact same condition as the in-app
  // banner (App.jsx), but backed by a native overlay so it still shows while some
  // OTHER app is in the foreground driving phone_task's actions.
  useEffect(() => {
    syncStopOverlay(
      taskCenterActive || status === "speaking",
      () => {
        stopAllTasks();
        stopSpeech();
      },
      {
        // Only offer the "draw over other apps" grant after the user has really used
        // JARVIS (so the launch greeting never pulls them into system settings), and
        // never mid phone-task (that path already has the free accessibility overlay).
        promptPermission: userInteractedRef.current && !taskCenterActive,
        onNeedsPermission: () =>
          pushWarning(
            "Opening a system setting so JARVIS can show a STOP button over other apps — turn on “Draw over other apps”, then it'll appear whenever JARVIS is speaking or busy.",
          ),
      },
    );
  }, [taskCenterActive, status, stopAllTasks, stopSpeech, pushWarning]);

  // ── Voice input (push-to-talk → mic → Groq Whisper → brain) ────────────────
  // `autoSend`: send when the speaker stops (tap-to-talk, assistant button). Hold-to-talk
  // callers leave it off and call finishListen on release.
  const startListen = useCallback(
    async ({ autoSend } = {}) => {
      if (busyRef.current || listeningRef.current || listenStartingRef.current) return false;
      if (!stored.groqKey && !stored.vertexSaJson) {
        pushWarning(
          "Voice input needs either a Vertex AI Service Account or Groq API key. Add one in Settings.",
        );
        return false;
      }
      const generation = ++listenGenerationRef.current;
      listenStartingRef.current = true;
      try {
        webSpeechTTS.stop(); // don't record JARVIS talking over you
        if (!micRef.current) micRef.current = new MicRecorder();
        await micRef.current.start();
        if (generation !== listenGenerationRef.current) {
          await micRef.current.stop();
          return false;
        }
        listeningRef.current = true;
        setStatus("listening");
        if (autoSend)
          micRef.current.onSpeechEnd(() => void finishListenRef.current?.({ auto: true }));
        // Tap-to-talk needs a second tap to send. If it never comes, listeningRef
        // stays true — and since isBusy() reads it, "Hey Jarvis" goes silently dead
        // for the rest of the session. Send what we have instead of hanging.
        clearTimeout(listenTimerRef.current);
        listenTimerRef.current = setTimeout(() => {
          void finishListenRef.current?.();
        }, MAX_LISTEN_MS);
        return true;
      } catch (e) {
        pushWarning("Couldn't access the microphone: " + (e?.message || e));
        listeningRef.current = false;
        setStatus("idle");
        return false;
      } finally {
        listenStartingRef.current = false;
      }
      // vertexSaJson is read above but was missing here, so a Vertex-only user (who
      // never gets a Groq key) kept the pre-hydration closure all session and the mic
      // refused to start.
    },
    [stored.groqKey, stored.vertexSaJson, pushWarning],
  );

  const cancelListen = useCallback(async () => {
    listenGenerationRef.current++;
    clearTimeout(listenTimerRef.current);
    const wasListening = listeningRef.current;
    listeningRef.current = false;
    if (wasListening && micRef.current) {
      try {
        await micRef.current.stop();
      } catch {
        /* Discard, never transcribe. */
      }
    }
    if (wasListening && !busyRef.current) setStatus("idle");
  }, []);

  // Stop recording, transcribe, and send the recognised text as a turn.
  const finishListen = useCallback(
    async ({ auto } = {}) => {
      if (!listeningRef.current || !micRef.current) return;
      const heardAt = Date.now();
      clearTimeout(listenTimerRef.current);
      listeningRef.current = false;
      setStatus("thinking");
      let blob = null;
      try {
        blob = await micRef.current.stop();
      } catch {
        /* ignore */
      }
      if (!blob || (!stored.groqKey && !stored.vertexSaJson)) {
        setStatus("idle");
        return;
      }
      try {
        const text = await transcribe(blob, {
          groqKey: stored.groqKey,
          vertexSaJson: stored.vertexSaJson,
        });
        // An auto-send may have heard nothing: don't send what Whisper invents for silence.
        if (text && !(auto && isNoiseTranscript(text))) {
          voiceMarksRef.current = {
            heardAt,
            transcribedAt: Date.now(),
            silenceMs: auto ? END_SILENCE_MS : 0,
          };
          await sendMessage(text); // appends the user bubble + asks the brain
        } else {
          setStatus("idle");
        }
      } catch (e) {
        pushWarning("Transcription failed: " + (e?.message || e));
        setStatus("idle");
      }
    },
    [stored.groqKey, stored.vertexSaJson, sendMessage, pushWarning],
  );

  // startListen's auto-send timer needs finishListen, which is defined after it.
  useEffect(() => {
    finishListenRef.current = finishListen;
  }, [finishListen]);

  // Tap-to-talk: tap to start; it sends when you stop talking, or on a second tap.
  const triggerListen = useCallback(() => {
    if (listeningRef.current) finishListen();
    else startListen({ autoSend: true });
  }, [startListen, finishListen]);

  // The phone's assistant button (AssistInbox.kt): JARVIS comes forward already listening,
  // as a sheet over the app the user was in (`assistCompact`). The sheet is polled from
  // the first frame; the press waits for the Keystore keys, or a cold start would say
  // there's no voice key. Native drops a press after 20 s, and so does this.
  const [assistCompact, setAssistCompact] = useState(false);
  const assistPressRef = useRef(0);
  useEffect(() => {
    const tick = async () => {
      // Native leaves the sheet whenever JARVIS leaves the screen (MainActivity.onStop).
      if (document.visibilityState !== "visible") return setAssistCompact(false);
      const { pressed, compact } = await pollAssist();
      setAssistCompact(compact);
      if (pressed) assistPressRef.current = Date.now();
      if (!assistPressRef.current || !secretsReady || !brainRef.current) return;
      const fresh = Date.now() - assistPressRef.current < 20_000;
      assistPressRef.current = 0;
      if (!fresh) return;
      webSpeechTTS.stop(); // pressed over a spoken reply: stop talking and listen
      if (busyRef.current) await new Promise((resolve) => setTimeout(resolve, 200));
      if (busyRef.current) pushWarning("Still working on your last request — STOP cancels it.");
      else void startListen({ autoSend: true });
    };
    void tick();
    const id = setInterval(tick, 500);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [secretsReady, startListen, pushWarning]);

  // Leave the sheet: `full` opens the whole app, otherwise back to the app it covered.
  const leaveAssist = useCallback(async (full = false) => {
    setAssistCompact(await closeAssist(full));
  }, []);

  // ── "Hey Jarvis" wake word (on-device openWakeWord via tauri-plugin-phone) ──
  // Runs whenever the toggle is on and a transcription credential exists. The
  // native engine listens locally for free; on detection we record the command,
  // transcribe it (Groq Whisper or Vertex Chirp) and hand it to the brain.
  const [wakeTriggered, setWakeTriggered] = useState(0);
  const alwaysOn = stored.wakeWord !== false; // default ON once a key exists
  const setAlwaysOnMode = useCallback((on) => {
    setStored((prev) => {
      const next = { ...prev, wakeWord: Boolean(on) };
      saveStored(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const groqKey = (stored.groqKey || "").trim();
    const saJson = (stored.vertexSaJson || "").trim();
    // Hand the desired state to the app-global singleton (brain/platform/wakeword).
    // We deliberately do NOT create/destroy the engine here or tear it down on
    // cleanup: the wake engine is an Android foreground service meant to outlive the
    // React tree, and coupling it to this effect's mount/unmount was the actual bug
    // (StrictMode + rapid startup re-renders tore its async native boot down
    // mid-flight, so start_wake_word never dispatched). syncWakeWord() is idempotent
    // by config signature — calling it every render is fine — and turns the engine
    // off itself when the toggle/keys go away (opts=null below).
    const wanted =
      alwaysOn && (groqKey || saJson)
        ? {
            groqKey,
            vertexSaJson: saJson,
            transcribe: (blob, o) => transcribe(blob, { groqKey, vertexSaJson: saJson, ...o }),
            isBusy: () => busyRef.current || listeningRef.current,
            onStatus: (s) => {
              if (s === "listening") setStatus("listening");
              else setStatus((cur) => (cur === "listening" ? "idle" : cur));
            },
            onCommand: (text) => {
              setWakeTriggered((n) => n + 1);
              void sendMessage(text);
            },
            onError: (msg) => pushWarning(`Wake word: ${msg}`),
            onFatal: (msg) => pushWarning(`“Hey Jarvis” stopped: ${msg}`),
          }
        : null;
    syncWakeWord(wanted);
    return undefined; // singleton owns lifecycle across re-renders — no teardown here
  }, [alwaysOn, stored.groqKey, stored.vertexSaJson, sendMessage, pushWarning]);

  // Speak a line via device TTS (unless muted). Used by the greeting + anywhere we
  // talk outside the sendMessage flow. Never gets the status stuck.
  const speak = useCallback(async (text) => {
    // Not into an open mic: the assistant button can start recording before the greeting.
    if (mutedRef.current || !text || listeningRef.current || listenStartingRef.current) return;
    try {
      setStatus("speaking");
      await webSpeechTTS.speak(text);
    } finally {
      if (!busyRef.current && !listeningRef.current) setStatus("idle");
    }
  }, []);

  // ── Greeting ────────────────────────────────────────────────────────────────
  // JARVIS introduces himself once, as soon as a key is configured (desktop greets
  // from the backend; on the phone there's none, so the brain greets itself).
  const greetedRef = useRef(false);
  useEffect(() => {
    if (greetedRef.current || !hasKey || !conversationHydrated) return;
    greetedRef.current = true;
    const hour = new Date().getHours();
    const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    const text = `${part}, sir. JARVIS online and at your service. How can I help?`;
    setMessages((prev) =>
      prev.length ? prev : [{ role: "jarvis", text, actions: [], finalized: true, id: uid() }],
    );
    void speak(text);
  }, [hasKey, speak, conversationHydrated]);

  // ── Live HUD panels (battery / network / weather) ────────────────────────────
  // Real device signals so the Power, Network and Weather panels aren't dead zeros.
  useEffect(() => subscribeTelemetry(setTelemetry), []);

  // Is the accessibility service on (the operator's hands)? Read on launch and each
  // time JARVIS comes back to the front — turning it on happens in Android Settings.
  const [appControlOn, setAppControlOn] = useState(null);
  useEffect(() => {
    const read = () => {
      if (document.visibilityState === "visible") {
        void androidPlatform.phone.isEnabled().then(setAppControlOn);
      }
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, []);
  // The home's weather comes from the same place as "what's the weather": a pinned place
  // first, then IP. The public IP alone placed it in whatever city the carrier's IP
  // geolocates to, ignoring the pin.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const [ip, here] = await Promise.all([
        resolveAmbientLocation(),
        locationRef.current.coords().catch(() => null),
      ]);
      if (cancelled) return;
      if (ip) setNetInfo(netInfoFrom(ip));
      // The service caches its first fix until a pin changes: without a pin, a fresh IP
      // lookup each refresh follows the phone when it travels.
      const loc = locationRef.current.pinnedPlace ? (here ?? ip) : (ip ?? here);
      if (!loc) return;
      const w = await fetchPanelWeather(loc).catch(() => null);
      if (!cancelled && w) setWeather(w);
    };
    void tick();
    const iv = setInterval(tick, 15 * 60 * 1000); // refresh quarter-hourly
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
  }, [stored.pinnedLocation]);

  // ── Model discovery (per-key) ────────────────────────────────────────────────
  // Ask each configured provider which models its key can serve → Settings dropdown.
  // Also feeds smart routing (brain/modelRanker.ts), so it runs keyless too: a
  // removed last key must clear its models from the ranking.
  // Not before the Keystore secrets load, for the same reason as the catalog below.
  const refreshModels = useCallback(async () => {
    if (!secretsReady) return;
    try {
      const groups = await discoverModels({
        gemini: stored.geminiKey,
        groq: stored.groqKey,
        vertexSaJson: stored.vertexSaJson,
      });
      if (groups.length > 1) setAvailableModels(groups); // >Auto means a provider answered
    } catch {
      /* keep the curated fallback in Settings */
    }
    // No LLM lookup of unknown models here: it spent the same Gemini quota chat and
    // phone tasks need, on every launch. The benchmark ranking above is free; the
    // search-grounded estimate runs only from the Re-rank button.
  }, [secretsReady, stored.geminiKey, stored.groqKey, stored.vertexSaJson]);
  useEffect(() => {
    // Data fetching in an effect is the intended use; the rule can't see that the
    // only setState in refreshModels runs after an await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshModels();
  }, [refreshModels]);

  // The pooled free providers' routes come from their live model lists, re-read
  // whenever their keys change (and on every launch). Without this they add nothing.
  // Not before the Keystore secrets load: a keyless refresh CLEARS every provider's
  // candidates, and if the keyed refresh after it then failed, the provider had
  // nothing left to fall back on until the next launch.
  const refreshPooled = useCallback(async () => {
    if (!secretsReady) return;
    await refreshCatalog({
      openrouter: stored.openrouterKey,
      mistral: stored.mistralKey,
      nvidia: stored.nvidiaKey,
    });
  }, [secretsReady, stored.openrouterKey, stored.mistralKey, stored.nvidiaKey]);
  useEffect(() => {
    void refreshPooled();
  }, [refreshPooled]);

  // Smart routing: the ranking Settings shows, and the Re-rank button (re-discover,
  // then look up every model the benchmark catalog doesn't cover again).
  const rerankModels = useCallback(async () => {
    await Promise.all([refreshModels(), refreshPooled()]);
    await estimateUnknownModels(stored.geminiKey);
  }, [refreshModels, refreshPooled, stored.geminiKey]);

  // ── Repair / connection self-test (mobile) ───────────────────────────────────
  // On a phone there are no downloadable runtime components — "Repair" instead runs a
  // layered self-test (raw network → each AI key) and reports exactly what's reachable,
  // so a silent failure becomes a clear, actionable message.
  const repairSetup = useCallback(async () => {
    pushWarning("Running a connection self-test…");
    const lines = [];
    // 1. Keyless network reachability — proves the device can hit the internet at all
    //    (and that the HTTP transport works), independent of any API key.
    try {
      const loc = await resolveAmbientLocation();
      lines.push(
        loc ? `✓ Network OK${loc.place ? ` (${loc.place})` : ""}` : "⚠ Network: no response",
      );
    } catch {
      lines.push("⚠ Network unreachable");
    }
    // 2. AI keys — discovery doubles as a key-validity + reachability check.
    if (stored.geminiKey || stored.groqKey || stored.vertexSaJson) {
      try {
        const groups = await discoverModels({
          gemini: stored.geminiKey,
          groq: stored.groqKey,
          vertexSaJson: stored.vertexSaJson,
        });
        const prov = groups.filter((g) => g.kind !== "auto" && g.kind !== "image");
        if (prov.length) {
          setAvailableModels(groups);
          prov.forEach((g) => lines.push(`✓ ${g.label}: ${g.opts.length} models`));
        } else {
          lines.push("⚠ AI key set but no models returned — check the key is valid.");
        }
      } catch (e) {
        lines.push("⚠ AI service unreachable: " + (e?.message || e));
      }
    } else {
      lines.push("⚠ No API key yet — add one in Settings → API Keys.");
    }
    pushWarning(lines.join("   ·   "));
  }, [stored.geminiKey, stored.groqKey, stored.vertexSaJson, pushWarning]);

  const sendLocation = useCallback((lat, lon) => {
    locationRef.current.setDeviceCoords(lat, lon);
  }, []);

  const sendManualLocation = useCallback(
    (loc) => {
      if (loc?.clear) {
        setStored((prev) => {
          const next = { ...prev, pinnedLocation: "" };
          saveStored(next);
          return next;
        });
        locationRef.current.clearPinned();
        pushWarning("Location pin cleared — I'll auto-detect again.");
        return;
      }
      const place = (loc?.place ?? loc?.label ?? "").trim();
      if (!place) {
        setStored((prev) => {
          const next = { ...prev, pinnedLocation: "" };
          saveStored(next);
          return next;
        });
        locationRef.current.clearPinned();
        pushWarning("Location pin cleared — I'll auto-detect again.");
        return;
      }
      setStored((prev) => {
        const next = { ...prev, pinnedLocation: place };
        saveStored(next);
        return next;
      });
      locationRef.current.setPinned(place);
      pushWarning(`Pinned your location to ${place}.`);
    },
    [pushWarning],
  );

  const sendScreen = useCallback((patch) => {
    // Customize's Reset sends the voice tool's verb; merging it stored a dead
    // `reset` key and nothing changed.
    if (patch?.reset) {
      applyScreenAction("reset", "", "", "");
      setScreen(loadScreenConfig());
      return;
    }
    setScreen(patchScreenConfig(patch || {}));
  }, []);

  const runAction = useCallback(
    async (spec) => {
      if (!spec?.type || !brainRef.current) return;
      const chat = await beginChat(`Run ${spec.type}`, "Run a quick tool");
      try {
        const result = await brainRef.current.executeAction(spec, chat.request);
        await chat.finish(result.summary);
        if (!result.ok && result.summary) pushWarning(result.summary);
        return result;
      } catch (error) {
        const summary = publicChatError(error);
        await chat.finish(summary);
        pushWarning(summary);
        return { ok: false, summary };
      }
    },
    [beginChat, pushWarning],
  );

  const setConversationModeOn = useCallback((on) => {
    const v = Boolean(on);
    setConversationMode(v);
    setStored((prev) => {
      const next = { ...prev, conversationMode: v };
      saveStored(next);
      return next;
    });
  }, []);
  const clearAgentTasks = useCallback(() => {
    setAgentTasks((prev) => prev.filter((task) => !TERMINAL_TASK_STATES.has(task.status)));
    setDismissedWorkflows(
      (prev) =>
        new Set([
          ...prev,
          ...workflowTasks
            .filter((task) => TERMINAL_TASK_STATES.has(task.status))
            .map((task) => task.id),
        ]),
    );
  }, [workflowTasks]);

  // ── Pairing controls (Phase 3) ──────────────────────────────────────────────
  // Pair (or re-pair) only from a complete expiring QR identity claim.
  const pairPC = useCallback((cfg) => {
    const next = sanitizePcConfig(cfg);
    if (!next || !savePcConfig(next)) return false;
    // Hold the PIN in memory only (sanitizePcConfig deliberately drops it, so it's
    // never written to storage). Used once for pairing.claim; reconnects don't need it.
    pcPinRef.current = String(cfg?.pin || "").trim();
    setPcConfig(next);
    return true;
  }, []);
  const unpairPC = useCallback(() => {
    pcPasskeyGateRef.current.respond(null);
    void stopScreen();
    pcPinRef.current = "";
    savePcConfig(null);
    kv.remove(PC_WAKE_KEY);
    pcWakeRef.current = [];
    clearKnownRemoteTaskCursors();
    setPcConfig(null);
    setAgentTasks((prev) => prev.filter((task) => task.source !== "pc"));
    setPermissionRequest(null);
    setClarifyRequest(null);
  }, [stopScreen]);

  // Denials are immediate. Approvals require a fresh biometric and are cleared
  // only after RemotePC accepts an exact, unexpired challenge correlation.
  const respondPermission = useCallback(
    async (id, approved) => {
      const pc = pcRef.current;
      if (!pc) return false;
      if (approved && !(await requireBiometric("Approve this exact consequential PC action"))) {
        pushWarning("Approval was not sent because biometric verification failed.");
        return false;
      }
      const accepted = pc.respondPermission(id, approved);
      if (accepted) setPermissionRequest(null);
      else {
        // The exact challenge is gone (expired or superseded) — leaving the dialog
        // up with silently-dead buttons is how approvals get "lost". Say so.
        pushWarning("That approval window had already closed, sir — please submit the task again.");
        setPermissionRequest(null);
      }
      return accepted;
    },
    [pushWarning, requireBiometric],
  );
  const respondClarify = useCallback((id, answer, taskId) => {
    if (pcRef.current && taskId) {
      pcRef.current.signal("task.answer", {
        task_id: taskId,
        prompt_id: id,
        answer,
      });
    } else if (pcRef.current) {
      pcRef.current.respondClarify(id, answer);
    }
    setClarifyRequest(null);
  }, []);

  // Mirror useWebSocket's return shape exactly so the HUD works unchanged. Fields
  // that have no phone meaning (yet) return inert defaults.
  return {
    status,
    messages,
    warnings,
    sysInfo,
    isConnected: true, // in-app brain — always "connected" → boot overlay clears
    wakeTriggered,
    appControlOn,
    telemetry,
    netInfo,
    weather,
    schedule,
    uiCommand,
    permissionRequest,
    pcPasskeyRequest,
    respondPcPasskey,
    clarifyRequest,
    muted,
    commands,
    clearCommands,
    recordings: {},
    browserState: { open: false, url: "", title: "", available: false, approved: false },
    controlState: { armed: false, available: false, seconds_left: 0, paused: false },
    screen,
    alwaysOn,
    conversationMode,
    activeApp: null,
    overlay: { enabled: false, mode: "except", apps: [] },
    agentTasks,
    taskCenterTasks: [...agentTasks, ...visibleWorkflowTasks],
    turnTimings,
    taskCenterActive,

    // A consequential (R2/R3) phone action waiting on the user's decision, and the
    // resolver the approval sheet calls with "allow" / "allow_task" / "deny".
    phoneApproval,
    resolvePhoneApproval,
    conversations,
    memory,
    listMemory,
    rememberFact,
    forgetMemory,
    setupProgress: null,

    // Remote PC (Phase 3) — pairing state + controls for the pairing screen.
    pcConfig,
    pcState,
    pairPC,
    unpairPC,

    // The user's TV (network ADB) — set up from the same Remote screen.
    tvConfig,
    pairTV,
    unpairTV,

    // Remote desktop (live WebRTC screen view + direct control).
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

    dismissWarning,
    clearAgentTasks,
    sendConfig,
    refreshModels,
    rerankModels,
    repairSetup,
    sendMessage,
    sendCommand,
    setPcCommandMode,
    activeAgent,
    pickAgent,
    triggerListen,
    stopSpeech,
    stopControl: stopRemoteControl,
    phoneTaskActive,
    stopPhoneTask,
    assistCompact,
    leaveAssist,
    stopTask,
    stopAllTasks,
    checkWorkflowTask,
    resumeWorkflowTask,
    pauseControl: () => {},
    sendCorrection: () => {},
    finishListen,
    pttStart: startListen,
    cancelListen,
    gesturePcAction,

    resetConversation,
    newConversation,
    openConversation,
    deleteConversation,
    listConversations,
    clearConversations,
    sendLocation,
    sendManualLocation,
    respondPermission,
    respondClarify,
    setMute,
    runAction,
    setBrowserOpen: () => {},
    sendUpload,
    searchNext,
    setSearchNext,
    sendScreen,
    setAlwaysOnMode,
    setConversationModeOn,
    wsSend: () => false,
  };
}

/** A file's bytes as base64, without the data-URL prefix. */
function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
