import { useState, useEffect } from "react";
import { IS_MOBILE } from "../hooks/useAssistant";
import {
  androidPlatform,
  getGrantedFolder,
  pickGrantedFolder,
  requestCalendarPermission,
  requestNotificationAccess,
} from "../brain/platform";
import { modelClassFor } from "../brain/modelPolicy";
import * as quota from "../brain/quota";
import { normalizeWakeSensitivity } from "../brain/platform/wakeword";
import {
  loadSkills,
  parseSkillFile,
  saveSkills,
  MAX_SKILLS,
  MAX_SKILL_FILE_CHARS,
} from "../brain/skillStore";
import Icon from "./Icon";
import EcosystemHealth from "./EcosystemHealth";
import AboutYou from "./AboutYou";
import SetupCheck from "./SetupCheck";
import UpdateSettings from "./UpdateSettings";
import { IntentLogGroup, SelfTestGroup } from "./SelfTest";
import StateMessage from "./StateMessage";
import EventLogSettings from "./EventLogSettings";
import PcToolsSettings from "./PcToolsSettings";
import DeviceLinkSettings from "./DeviceLinkSettings";
import McpSettings from "./McpSettings";
import AlarmClashSetting from "./AlarmClashSetting";
import GestureControls from "./GestureControls";
import VoicePicker from "./VoicePicker";
import { ActionRow, Field, Group, More, Toggle, WIDE_QUERY, Warn } from "./Sheet";
import { useAndroidBack } from "../hooks/useAndroidBack";

// Fallback model groups — used only until the backend's per-key discovery arrives
// via sysInfo.available_models (Phase 3), which lists ONLY models the active keys
// can actually serve (Vertex curated / Gemini-key / Groq / local Ollama). Kept
// deliberately tiny; the live discovered list supersedes it.
const FALLBACK_GROUPS = [
  { label: "Auto", opts: [{ value: "auto", label: "Auto — pick the best model per request" }] },
];

const MOBILE_FALLBACK_GROUPS = [
  { label: "Auto", opts: [{ value: "auto", label: "Auto — pick the best free-tier model" }] },
];

// Settings ▸ Voice ▸ Languages I speak: what speech-to-text listens for (stt.ts
// speechOptions). The values are SPEECH_LANGUAGES there.
const SPEECH_LANGUAGE_OPTS = [
  {
    value: "en",
    label: "English",
    hint: "Speech is written as English, even when a word isn't.",
  },
  {
    value: "en-hi",
    label: "English and Hindi",
    hint: "Hinglish is written in Roman letters, the way you'd type it: “torch on karo aur volume kam karo”.",
  },
  {
    value: "auto",
    label: "Any language (detect it)",
    hint: "Each request is written in the language you spoke. Instant phone commands are English only; anything else is answered by the AI model.",
  },
];

const TTS_OPTS = [
  { value: "piper", label: "Piper — offline neural voice, free", short: "Piper" },
  { value: "elevenlabs", label: "ElevenLabs — premium cloud, needs a key", short: "ElevenLabs" },
  { value: "chirp", label: "Google Chirp 3 HD — on your GCP credits", short: "Chirp 3 HD" },
  { value: "edge-tts", label: "Edge TTS — online", short: "Edge TTS" },
  { value: "pyttsx3", label: "pyttsx3 — offline, robotic", short: "pyttsx3" },
  { value: "off", label: "Off", short: "Off" },
];

const PROVIDER_NAME = {
  auto: "Auto",
  vertex: "Vertex AI",
  gemini: "Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
  nvidia: "NVIDIA NIM",
  mistral: "Mistral",
  offline: "Offline",
};

// The phone's index: the everyday pages, then the rest folded under one Advanced row.
const MOBILE_SECTIONS = [
  ["", ["voice", "keys", "models", "linked", "interface", "about", "doctor"]],
  ["Advanced", ["location", "calendar", "files", "skills", "routing", "gestures", "diagnostics"]],
];
const ADVANCED_IDS = MOBILE_SECTIONS[1][1];

const isGemini = (m) => /^(gemini|gemma)/i.test(m || "");

/* ── Building blocks (shared ones live in Sheet.jsx) ─────────────────────────── */

/** Two-click Remove for a saved key (the first click arms, the second deletes). */
function RemoveKey({ name, configured, onSave }) {
  const [armed, setArmed] = useState(false);
  if (!configured) return null;
  return (
    <button
      type="button"
      className={`key-remove ${armed ? "key-remove--armed" : ""}`}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onSave({ [name]: "" }); // an empty value deletes the stored secret
      }}
      onBlur={() => setArmed(false)}
      title="Delete this saved key"
    >
      {armed ? "Confirm remove" : "Remove"}
    </button>
  );
}

/** A secret: name, whether one is stored, and a write-only field to replace it. */
function KeyField({
  label,
  note,
  configured,
  status,
  value,
  onChange,
  placeholder,
  multiline,
  removeName,
  onSave,
}) {
  const Input = multiline ? "textarea" : "input";
  return (
    <div className="sp-field sp-key">
      <div className="sp-key-hd">
        <span className="sp-label">{label}</span>
        <span className={`sp-lamp ${configured ? "sp-lamp--on" : ""}`}>
          {status || (configured ? "Connected" : "Not set")}
        </span>
        {removeName && <RemoveKey name={removeName} configured={configured} onSave={onSave} />}
      </div>
      {note && <div className="sp-desc">{note}</div>}
      <Input
        className="sp-input sp-mono"
        type={multiline ? undefined : "password"}
        rows={multiline ? 2 : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={configured ? "Saved. Paste a new key to replace it" : placeholder}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}

/* ── Routing + quota readouts ──────────────────────────────────────────────── */

/**
 * Free-tier route health.
 *
 * JARVIS benches a model+key after a 429 and skips it until it recovers, which is
 * what stops the free tier dead-ending on rate limits. Without this panel that is
 * entirely invisible: "I've used up the free quota, back in about 4 minutes" is
 * unverifiable, and a route benched for a day off one bad window has no way back
 * short of re-saving your keys. Read-only apart from the reset.
 */
function QuotaPanel() {
  const [snap, setSnap] = useState(() => quota.snapshot());
  // Countdowns go stale on their own, so re-read while the panel is open.
  useEffect(() => {
    const t = setInterval(() => setSnap(quota.snapshot()), 5000);
    return () => clearInterval(t);
  }, []);

  const benched = snap.benched ?? [];
  const remaining = Object.entries(snap.remaining ?? {});

  const label = (s) => {
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${Math.round(s / 3600)}h`;
    return "tomorrow";
  };

  return (
    <Group title="Rate limits">
      <div className="sp-field">
        {benched.length === 0 ? (
          <div className="sp-status">
            <span className="sp-lamp sp-lamp--on">All routes available</span>
          </div>
        ) : (
          <>
            <div className="sp-status">
              <span className="sp-lamp sp-lamp--warn">
                {benched.length} resting after a rate limit
              </span>
              <button
                type="button"
                className="sp-btn sp-btn--quiet"
                onClick={() => {
                  quota.clear();
                  setSnap(quota.snapshot());
                }}
              >
                Clear all
              </button>
            </div>
            <div className="sp-table">
              {benched.map((b) => (
                <div className="quota-row" key={`${b.route}`}>
                  <span className="quota-route">{b.route.split("\u001f").join(" / ")}</span>
                  <span className="quota-eta">back in {label(b.secondsLeft)}</span>
                </div>
              ))}
            </div>
          </>
        )}
        {remaining.length > 0 && (
          <div className="sp-desc">
            Reported remaining:{" "}
            {remaining.map(([k, v]) => `${k.split("\u001f").pop()} ${v}`).join(", ")}
          </div>
        )}
        <More>
          A route is one model on one key. After a rate limit JARVIS rests that route and uses the
          next one instead of failing. Clearing only helps if you&apos;ve fixed the cause.
        </More>
      </div>
    </Group>
  );
}

/**
 * Smart routing (brain/modelRanker.ts). Every model the keys reach is ranked from
 * benchmarks (an LLM with Google Search only estimates the ones the catalog lacks);
 * each request goes to the weakest model that is still good enough, falling through
 * to the next on failure. Re-ranked on its own whenever a key is added or removed.
 */
const TIER_LABEL = { fast: "Fast", mid: "Everyday", flagship: "Flagship" };
const SOURCE_LABEL = { benchmark: "Benchmark", llm: "Estimated", guess: "Unscored" };

function RoutingSection({ routing, onRerank }) {
  const r = routing || {};
  const models = r.models || [];
  const c = r.counts || {};
  return (
    <Group title="Model ranking">
      <div className="sp-field">
        <div className="sp-status">
          <span className={`sp-lamp ${models.length ? "sp-lamp--on" : ""}`}>
            {r.in_progress
              ? "Ranking…"
              : models.length
                ? `${models.length} models ranked`
                : "Not ranked yet"}
          </span>
          {onRerank && (
            <button
              type="button"
              className="sp-btn sp-btn--quiet"
              disabled={!!r.in_progress}
              onClick={onRerank}
              title="Re-read every provider's models and look up the ones without benchmark data again"
            >
              {r.in_progress ? "Ranking…" : "Re-rank"}
            </button>
          )}
        </div>
        {/* The last ranking run's own outcome already carries the counts, so it
            replaces the computed summary instead of repeating it. */}
        {models.length === 0 && !r.in_progress ? (
          <div className="sp-desc">
            JARVIS ranks your models once it can see them. Until then it uses its built-in Gemini
            and Groq tiers.
          </div>
        ) : (
          !r.in_progress && (
            <div className="sp-desc">
              {r.last_result ||
                `${c.benchmark || 0} of ${models.length} scored from benchmarks` +
                  (c.llm ? `, ${c.llm} estimated` : "") +
                  (c.guess ? `, ${c.guess} not scored yet` : "") +
                  "."}
            </div>
          )
        )}
      </div>
      {models.length > 0 && (
        <div className="route-list">
          {models.map((m, i) => (
            <div className="route-row" key={`${m.provider}/${m.model}`} title={m.basis || ""}>
              <span className="route-n">{i + 1}</span>
              <span className="route-id">{m.model}</span>
              <span className={`route-tier route-tier--${m.tier}`}>
                {TIER_LABEL[m.tier] || m.tier}
              </span>
              <span className="route-score">{m.score}</span>
              <span className={`route-note route-src--${m.source}`}>
                {m.provider}, {(SOURCE_LABEL[m.source] || m.source).toLowerCase()}
                {m.basis ? ` (${m.basis})` : ""}
                {!m.tools ? ". Chat only, no tool calling" : ""}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="sp-field">
        <More>
          Each request gets the weakest tier that can handle it: quick chat goes to Fast, everyday
          commands to Everyday, hard reasoning to Flagship. If that model fails or hits a rate
          limit, the next one in line takes over, then stronger tiers, then weaker. The ranking
          refreshes on its own when you add or remove a key.
          <br />
          <br />
          Scores come from the Artificial Analysis Intelligence Index ({r.catalog ||
            "benchmark"}{" "}
          snapshot). Models it doesn&apos;t cover are estimated by {r.estimated_by || "an LLM"} with
          Google Search when you press Re-rank.
        </More>
      </div>
    </Group>
  );
}

/* ── Settings ──────────────────────────────────────────────────────────────── */

export default function Settings({
  updater,
  initialPage, // open on this page (the home screen's Status rows link straight in)
  sysInfo,
  onClose,
  onSave,
  onSetLocation,
  onRefreshModels,
  onRerankModels,
  onRepairSetup,
  onSelfTest,
  onOpenCustomize,
  gestureControls,
  onOpenHandsFree,
  pcState,
  pcVersion,
  pcTools,
  deviceLink,
  mcp,
  tasks,
  onPair,
}) {
  // Re-discover models when the panel opens so the dropdown is current (e.g. a
  // local Ollama model pulled since launch, or a key just added in another client).
  // Cheap — the backend skips the network when credentials are unchanged.
  useEffect(() => {
    onRefreshModels && onRefreshModels();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once per open, not per sysInfo change

  // ponytail: read once on open; resizing across the breakpoint mid-session keeps the first layout.
  const [wide] = useState(() => window.matchMedia?.(WIDE_QUERY).matches ?? false);
  const [page, setPage] = useState(initialPage || (wide ? "models" : null));
  const [query, setQuery] = useState(""); // the index's search box, as on the desktop
  const [advancedOpen, setAdvancedOpen] = useState(
    () => IS_MOBILE && ADVANCED_IDS.includes(initialPage),
  );

  // With unsaved edits the first close (Back, Esc, ✕ or a tap outside) only warns, so a
  // stray tap can't throw away a pasted key (as on the desktop). `requestClose` is
  // declared below, where `dirty` is known; these handlers only run after render.
  const [closeArmed, setCloseArmed] = useState(false);

  // Android back: leave the page first, then close Settings.
  useAndroidBack(true, () => (!wide && page ? setPage(null) : requestClose()));

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && requestClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Prefer the backend's per-key discovered list; fall back to the curated set
  // until it lands. Both share the {label, opts:[{value,label}]} shape.
  const modelGroups =
    Array.isArray(sysInfo.available_models) && sysInfo.available_models.length
      ? sysInfo.available_models
      : IS_MOBILE
        ? MOBILE_FALLBACK_GROUPS
        : FALLBACK_GROUPS;
  const allValues = modelGroups.flatMap((g) =>
    g.opts.filter((o) => o.selectable !== false).map((o) => o.value),
  );
  // Local (Ollama) models discovered by the backend — the offline-mode picker.
  const localOpts = modelGroups.find((g) => g.kind === "local")?.opts ?? [];
  // "" means no override, which the brain treats exactly like "auto".
  const [model, setModel] = useState((sysInfo.model_override ?? sysInfo.model) || "auto");
  // Provider EDITION: vertex | gemini | groq (| offline on desktop). Keep the
  // reported mode verbatim — coercing vertex→gemini silently kicked mobile users
  // off their Vertex AI (GCP credit) tier every time they saved Settings.
  const [providerMode, setProviderMode] = useState(
    sysInfo.provider_mode || (IS_MOBILE ? "auto" : "groq"),
  );
  const [wakeWordOn, setWakeWordOn] = useState(sysInfo.wake_word !== false);
  const [ttsVoice, setTtsVoice] = useState(sysInfo.tts_voice ?? "");
  const [speechLanguages, setSpeechLanguages] = useState(sysInfo.speech_languages || "en");
  const [handsFreeOn, setHandsFreeOn] = useState(sysInfo.hands_free === true);
  const [wakeSensitivity, setWakeSensitivity] = useState(
    normalizeWakeSensitivity(sysInfo.wake_sensitivity),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [autoSwitch, setAutoSwitch] = useState(sysInfo.auto_switch_models !== false);
  const [offlineModel, setOfflineModel] = useState(sysInfo.offline_model ?? "");
  const [ollamaUrl, setOllamaUrl] = useState(sysInfo.ollama_url ?? "http://localhost:11434");
  const [locInput, setLocInput] = useState("");
  const [grantedFolder, setGrantedFolderState] = useState(() => getGrantedFolder());
  const chooseFolder = async () => {
    const res = await pickGrantedFolder();
    if (res.ok && res.folder) setGrantedFolderState(res.folder);
  };
  const pinnedLoc = sysInfo.manual_location; // {lat,lon,label} or null = automatic
  const pinLocation = () => {
    const p = locInput.trim();
    if (p && onSetLocation) {
      onSetLocation({ place: p });
      setLocInput("");
    }
  };
  const [tts, setTts] = useState(sysInfo.tts ?? "piper");
  const [dirs, setDirs] = useState(sysInfo.allowed_dirs ?? []);
  const [newDir, setNewDir] = useState("");
  const [storageDir, setStorageDir] = useState(sysInfo.storage_dir ?? "");
  const [vertexSaJson, setVertexSaJson] = useState("");
  const [groqKey, setGroqKey] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [openrouterKey, setOpenrouterKey] = useState("");
  const [mistralKey, setMistralKey] = useState("");
  const [nvidiaKey, setNvidiaKey] = useState("");
  const [tavilyKey, setTavilyKey] = useState("");
  const [keenableKey, setKeenableKey] = useState("");
  const [elevenKey, setElevenKey] = useState("");
  const [mapsKey, setMapsKey] = useState("");
  const [sysAlerts, setSysAlerts] = useState(!!sysInfo.system_alerts);
  const [calendarSync, setCalendarSync] = useState(sysInfo.calendar_sync !== false);
  const [pcCommands, setPcCommands] = useState(sysInfo.pc_commands !== false);
  const [waMode, setWaMode] = useState(sysInfo.wa_mode || "off");
  const [waAllowed, setWaAllowed] = useState(sysInfo.wa_allowed || "");
  const [telegramOn, setTelegramOn] = useState(sysInfo.telegram_on === true);
  const [telegramAllowed, setTelegramAllowed] = useState(sysInfo.telegram_allowed || "");
  const [bgAnswer, setBgAnswer] = useState(sysInfo.bg_answer === true);
  const [telegramToken, setTelegramToken] = useState("");
  const [autopilotModel, setAutopilotModel] = useState(sysInfo.autopilot_model ?? "");
  const [autopilotThinking, setAutopilotThinking] = useState(
    (sysInfo.autopilot_thinking ?? -1) === 0 ? "off" : "dynamic",
  );
  const [autopilotVision, setAutopilotVision] = useState(sysInfo.autopilot_vision !== false);
  const [ovlEnabled, setOvlEnabled] = useState(sysInfo.overlay?.enabled !== false);
  const [ovlApps, setOvlApps] = useState(sysInfo.overlay?.apps ?? []);
  // Preserve whatever mode is in effect (it can be changed by voice via
  // set_overlay) so saving Settings doesn't silently reset it to "except".
  const [ovlMode] = useState(sysInfo.overlay?.mode ?? "except");
  const [newApp, setNewApp] = useState("");
  const [skills, setSkills] = useState(() => loadSkills());
  const [skillMessage, setSkillMessage] = useState("");
  const [importingSkill, setImportingSkill] = useState(false);

  const importSkill = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImportingSkill(true);
    try {
      if (file.size > MAX_SKILL_FILE_CHARS * 4) throw new Error("The skill file is too large.");
      const imported = parseSkillFile(file.name, await file.text());
      const current = loadSkills();
      if (current.length >= MAX_SKILLS) throw new Error("You have reached the 50-skill limit.");
      const next = [...current, imported];
      saveSkills(next);
      setSkills(next);
      setSkillMessage(`Imported “${imported.name}”. Review its instructions, then enable it.`);
    } catch (error) {
      setSkillMessage(error?.message || "Could not import this skill.");
    } finally {
      input.value = "";
      setImportingSkill(false);
    }
  };

  const changeSkills = (next) => {
    try {
      saveSkills(next);
      setSkills(next);
      setSkillMessage("Skill library saved.");
    } catch (error) {
      setSkillMessage(error?.message || "Could not save the skill library.");
    }
  };

  const addApp = () => {
    const a = newApp
      .trim()
      .toLowerCase()
      .replace(/\.exe$/, "");
    if (a && !ovlApps.includes(a)) setOvlApps([...ovlApps, a]);
    setNewApp("");
  };
  const removeApp = (a) => setOvlApps(ovlApps.filter((x) => x !== a));

  const addDir = () => {
    const d = newDir.trim().replace(/^["']|["']$/g, "");
    if (d && !dirs.includes(d)) setDirs([...dirs, d]);
    setNewDir("");
  };
  const removeDir = (d) => setDirs(dirs.filter((x) => x !== d));

  const buildCfg = () => {
    // Image models are intentionally not chat models. A hand-typed image id must
    // not sneak around the disabled entry in the model picker.
    const chatModel = modelClassFor(model) === "image" ? "auto" : model;
    const cfg = {
      model_override: chatModel,
      tts,
      allowed_dirs: dirs,
      system_alerts: sysAlerts,
      calendar_sync: calendarSync,
      overlay: { enabled: ovlEnabled, mode: ovlMode, apps: ovlApps },
      autopilot_model: autopilotModel.trim(),
      autopilot_thinking: autopilotThinking === "off" ? 0 : -1,
      autopilot_vision: autopilotVision,
      provider_mode: providerMode,
    };
    cfg.auto_switch_models = autoSwitch;
    if (IS_MOBILE) cfg.wake_word = wakeWordOn;
    if (IS_MOBILE) cfg.wake_sensitivity = wakeSensitivity;
    if (IS_MOBILE) cfg.tts_voice = ttsVoice;
    if (IS_MOBILE) cfg.speech_languages = speechLanguages;
    if (IS_MOBILE) cfg.hands_free = handsFreeOn;
    if (IS_MOBILE) {
      cfg.pc_commands = pcCommands;
      cfg.wa_mode = waMode;
      cfg.wa_allowed = waAllowed;
      cfg.telegram_on = telegramOn;
      cfg.telegram_allowed = telegramAllowed;
      cfg.bg_answer = bgAnswer;
      if (telegramToken.trim()) cfg.telegram_bot_token = telegramToken.trim();
    }
    // Offline-only fields — sent just for the offline edition so switching modes
    // doesn't trigger needless model re-discovery.
    if (providerMode === "offline") {
      cfg.offline_model = offlineModel.trim();
      cfg.ollama_url = ollamaUrl.trim();
    }
    if (storageDir.trim()) cfg.storage_dir = storageDir.trim();
    if (vertexSaJson.trim()) cfg.vertex_sa_json = vertexSaJson.trim();
    if (groqKey.trim()) cfg.groq_api_key = groqKey.trim();
    if (geminiKey.trim()) cfg.gemini_api_key = geminiKey.trim();
    if (openrouterKey.trim()) cfg.openrouter_api_key = openrouterKey.trim();
    if (mistralKey.trim()) cfg.mistral_api_key = mistralKey.trim();
    if (nvidiaKey.trim()) cfg.nvidia_api_key = nvidiaKey.trim();
    if (tavilyKey.trim()) cfg.tavily_api_key = tavilyKey.trim();
    if (keenableKey.trim()) cfg.keenable_api_key = keenableKey.trim();
    if (elevenKey.trim()) cfg.elevenlabs_api_key = elevenKey.trim();
    if (mapsKey.trim()) cfg.google_maps_key = mapsKey.trim();
    return cfg;
  };
  const cfgNow = JSON.stringify(buildCfg());
  const [cfgOnOpen] = useState(cfgNow);
  const dirty = cfgNow !== cfgOnOpen;
  function requestClose() {
    if (dirty && !closeArmed) setCloseArmed(true);
    else onClose();
  }

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError("");
    try {
      if ((await onSave(buildCfg())) === false) {
        setSaveError("Some settings could not be saved. Check the warning and try again.");
        return;
      }
      onRefreshModels && onRefreshModels();
      onClose();
    } catch (error) {
      setSaveError(error?.message || "Could not save settings. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const geminiSelected = isGemini(model);
  const nativeAudio = /native-audio/.test(model);
  const imageModelSelected = modelClassFor(model) === "image";

  /* ── Pages ── */

  const desktopModelsPage = (
    <>
      <Group title="Provider">
        <Field>
          <select
            className="sp-input"
            value={providerMode}
            onChange={(e) => setProviderMode(e.target.value)}
            aria-label="AI provider"
          >
            <option value="vertex">Vertex AI — Gemini on your Google Cloud credits</option>
            <option value="gemini">Gemini API key — with Groq as fallback</option>
            <option value="offline">Offline — a local Ollama model, no cloud</option>
          </select>
          {providerMode === "vertex" &&
            (sysInfo.has_vertex_sa ? (
              <div className="sp-desc">
                Billed to your Google Cloud project through your gcloud login. Login detected.
              </div>
            ) : (
              <Warn>
                No gcloud login found. Run <code>gcloud auth application-default login</code>.
              </Warn>
            ))}
          {providerMode === "gemini" &&
            (sysInfo.has_gemini_key ? (
              <div className="sp-desc">Gemini runs on your API key. Vertex stays off.</div>
            ) : (
              <Warn>Add a Gemini key in API keys.</Warn>
            ))}
        </Field>
        {providerMode === "offline" && (
          <>
            <Field
              label="Local model"
              hint="Slower and less capable than the cloud tiers. Commands still work."
            >
              <select
                className="sp-input"
                value={offlineModel}
                onChange={(e) => setOfflineModel(e.target.value)}
              >
                <option value="">Auto — first installed model</option>
                {localOpts.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {localOpts.length === 0 && (
                <Warn>
                  No local models at {ollamaUrl}. Install Ollama, then pull one, e.g.{" "}
                  <code>ollama pull llama3.1</code>.
                </Warn>
              )}
            </Field>
            <Field label="Ollama address">
              <input
                type="text"
                className="sp-input sp-mono"
                value={ollamaUrl}
                onChange={(e) => setOllamaUrl(e.target.value)}
                placeholder="http://localhost:11434"
              />
            </Field>
          </>
        )}
      </Group>

      <Group title="Chat model">
        <Field>
          <select
            className="sp-input"
            value={allValues.includes(model) ? model : "__custom"}
            onChange={(e) => {
              if (e.target.value !== "__custom") setModel(e.target.value);
            }}
            aria-label="Chat model"
          >
            {modelGroups.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.opts.map((o) => (
                  <option key={o.value} value={o.value} disabled={o.selectable === false}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ))}
            {!allValues.includes(model) && <option value="__custom">Custom: {model}</option>}
          </select>
          {geminiSelected && sysInfo.has_vertex_sa && (
            <div className="sp-desc">Served through Vertex AI on your Google Cloud credits.</div>
          )}
          {geminiSelected && !sysInfo.has_vertex_sa && !sysInfo.has_gemini_key && (
            <Warn>
              This is a Gemini model. Add a Gemini key in API keys, or sign in to Vertex with
              gcloud.
            </Warn>
          )}
          {imageModelSelected && (
            <Warn>
              Image models only make images, so saving keeps Auto for chat. Ask JARVIS for an image
              and it uses this model on its own.
            </Warn>
          )}
          {nativeAudio && (
            <div className="sp-desc">
              Native-audio models talk through Google&apos;s Live API: full-duplex voice with
              barge-in, no Whisper or TTS. Typed messages use a Gemini text model. Needs Vertex or a
              Gemini key.
            </div>
          )}
          <details className="sp-more" open={!allValues.includes(model)}>
            <summary>Use a model ID</summary>
            <input
              type="text"
              className="sp-input sp-mono"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="exact model id"
              spellCheck={false}
            />
          </details>
          <More>
            In Auto, each request goes to the weakest ranked model that can handle it, across every
            provider you have a key for. The order is under Routing. Image requests skip chat and go
            straight to an image-only Gemini model.
          </More>
        </Field>
        <Toggle
          label="Fall back when a model is unavailable"
          checked={autoSwitch}
          onChange={setAutoSwitch}
          hint={
            autoSwitch
              ? "If your model is rate-limited or down, the next one in the routing order answers, and the reply says so."
              : "Only this model is used. Several keys for it still rotate. When it runs out, the turn fails and says so."
          }
        />
      </Group>
    </>
  );

  // Phone: the provider list is Auto plus every provider you have a key for, and
  // the model list is exactly what those keys reach (sysInfo.reachable_models). An
  // option's value carries its provider ("groq::llama-…"): the same id can be
  // served by two providers, and picking a model picks its provider too.
  const keyedProviders = ["gemini", "vertex", "groq", "openrouter", "nvidia", "mistral"].filter(
    (p) => (p === "vertex" ? sysInfo.has_vertex_sa : sysInfo[`has_${p}_key`]),
  );
  const reachable = (sysInfo.reachable_models || []).filter(
    (g) => providerMode === "auto" || g.provider === providerMode,
  );
  const modelValue = model === "auto" ? "auto" : `${providerMode}::${model}`;
  const modelListed = reachable.some((g) =>
    g.models.some((m) => `${g.provider}::${m}` === modelValue),
  );
  const providerName = PROVIDER_NAME[providerMode] || providerMode;
  const pickProvider = (next) => {
    setProviderMode(next);
    // A model the new provider can't serve would silently stop routing.
    const stays =
      next === "auto" ||
      (sysInfo.reachable_models || []).some((g) => g.provider === next && g.models.includes(model));
    if (!stays) setModel("auto");
  };
  const fallbackHint =
    model !== "auto"
      ? autoSwitch
        ? `If ${model} is rate-limited or down, another ${providerName} model answers first, then other providers. The reply says so.`
        : `Only ${model} is used. Several keys for it still rotate. When it runs out, the turn fails and says so.`
      : autoSwitch
        ? `If every ${providerName} model is rate-limited or down, another provider answers, and the reply says so.`
        : `Only ${providerName} models are used. When they're all out, the turn fails and says so.`;

  const mobileModelsPage = (
    <>
      <Group title="Provider">
        <Field
          hint={
            providerMode === "auto"
              ? "Each request goes to the best model across all your keys."
              : `Chat and phone tasks use ${providerName}. Voice input isn't affected.`
          }
        >
          <select
            className="sp-input"
            value={providerMode}
            onChange={(e) => pickProvider(e.target.value)}
            aria-label="AI provider"
          >
            <option value="auto">Auto</option>
            {keyedProviders.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_NAME[p]}
              </option>
            ))}
            {providerMode !== "auto" && !keyedProviders.includes(providerMode) && (
              <option value={providerMode}>{providerName} (no key)</option>
            )}
          </select>
          {["openrouter", "nvidia", "mistral"].includes(providerMode) && (
            <Warn>
              {providerName}&apos;s free models run on shared capacity and are often busy, so
              replies can be slow or fail.
            </Warn>
          )}
        </Field>
      </Group>

      <Group title="Chat model">
        <Field
          hint={
            model !== "auto"
              ? `Every request goes to ${model} on ${providerName}.`
              : providerMode === "auto"
                ? "JARVIS picks the model for each request: a quick one for small talk, a stronger one for real work."
                : `JARVIS picks the best ${providerName} model for each request.`
          }
        >
          <select
            className="sp-input"
            value={modelListed || model === "auto" ? modelValue : "__custom"}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "__custom") return;
              if (v === "auto") return setModel("auto");
              const [p, ...rest] = v.split("::");
              setProviderMode(p);
              setModel(rest.join("::"));
            }}
            aria-label="Chat model"
          >
            <option value="auto">
              {providerMode === "auto" ? "Auto" : `Auto — best ${providerName} model`}
            </option>
            {reachable.map((g) => (
              <optgroup key={g.provider} label={PROVIDER_NAME[g.provider]}>
                {g.models.map((m) => (
                  <option key={m} value={`${g.provider}::${m}`}>
                    {m}
                  </option>
                ))}
              </optgroup>
            ))}
            {!modelListed && model !== "auto" && (
              <option value="__custom">{model} (not reachable)</option>
            )}
          </select>
          {reachable.length === 0 && (
            <div className="sp-desc">Models appear here once your keys&apos; model lists load.</div>
          )}
          {!modelListed && model !== "auto" && (
            <Warn>None of your keys list {model} any more. Pick another model or Auto.</Warn>
          )}
        </Field>
        {!(providerMode === "auto" && model === "auto") && (
          <Toggle
            label="Fall back when unavailable"
            checked={autoSwitch}
            onChange={setAutoSwitch}
            hint={fallbackHint}
          />
        )}
        <div className="sp-field">
          <More>
            Auto sends each request to the weakest ranked model that can handle it; the order is
            under Routing. If that model is rate-limited, the next one takes over. Image requests
            skip chat and go straight to an image-only Gemini model.
          </More>
        </div>
      </Group>
    </>
  );

  const modelsPage = IS_MOBILE ? mobileModelsPage : desktopModelsPage;

  const routingPage = (
    <>
      <RoutingSection routing={sysInfo.routing} onRerank={onRerankModels} />
      <QuotaPanel />
    </>
  );

  const multiKeyHint =
    "Free-tier limits count per key. Paste several, one per line, and JARVIS rotates through them.";
  const keysPage = (
    <>
      <p className="sp-lede">
        {IS_MOBILE
          ? "Keys stay on this device. A saved key is never shown again; paste a new one to replace it."
          : "Keys are stored in app data, outside the project folder. A saved key is never shown again."}
      </p>
      {IS_MOBILE && providerMode === "vertex" ? (
        <Group title="Vertex AI">
          <KeyField
            label="Service account JSON"
            configured={sysInfo.has_vertex_sa}
            status={sysInfo.vertex_project ? `Project ${sysInfo.vertex_project}` : undefined}
            note="Runs Gemini chat on your Google Cloud credits."
            value={vertexSaJson}
            onChange={setVertexSaJson}
            placeholder="Paste the whole JSON file"
            multiline
          />
          <KeyField
            label="Groq"
            configured={sysInfo.has_groq_key}
            note="Optional. Uses Whisper for “Hey Jarvis” and voice input instead of Chirp. Chat stays on Vertex."
            value={groqKey}
            onChange={setGroqKey}
            placeholder="gsk_…"
            removeName="groq_api_key"
            onSave={onSave}
          />
        </Group>
      ) : (
        <Group title="Chat and voice">
          <KeyField
            label="Groq"
            configured={sysInfo.has_groq_key}
            note="Voice input and chat."
            value={groqKey}
            onChange={setGroqKey}
            placeholder="gsk_…  one per line"
            multiline
            removeName="groq_api_key"
            onSave={onSave}
          />
          <KeyField
            label={IS_MOBILE ? "Google" : "Gemini"}
            configured={sysInfo.has_gemini_key}
            value={geminiKey}
            onChange={setGeminiKey}
            placeholder={IS_MOBILE ? "AIza… or AQ.…  one per line" : "AIza…  one per line"}
            multiline
            removeName="gemini_api_key"
            onSave={onSave}
          />
          <div className="sp-field">
            <div className="sp-desc">{multiKeyHint}</div>
          </div>
        </Group>
      )}
      {IS_MOBILE && (
        <Group title="Extra free providers">
          {[
            ["OpenRouter", "openrouter", openrouterKey, setOpenrouterKey, "sk-or-…"],
            ["NVIDIA NIM", "nvidia", nvidiaKey, setNvidiaKey, "nvapi-…"],
            ["Mistral", "mistral", mistralKey, setMistralKey, "Mistral API key"],
          ].map(([label, id, value, set, hint]) => (
            <KeyField
              key={id}
              label={label}
              configured={sysInfo[`has_${id}_key`]}
              value={value}
              onChange={set}
              placeholder={hint}
              removeName={`${id}_api_key`}
              onSave={onSave}
            />
          ))}
          <div className="sp-field">
            <div className="sp-desc">
              More free quota. Their free models are found and ranked alongside Gemini and Groq.
            </div>
            <Warn>
              Whatever a fallback answers includes what&apos;s on screen during a phone task.
              Mistral&apos;s free tier trains on the data it&apos;s sent.
            </Warn>
          </div>
        </Group>
      )}
      {IS_MOBILE && (
        <Group title="Web search backup">
          <KeyField
            label="Tavily"
            configured={sysInfo.has_tavily_key}
            note="Used only when Gemini search can't answer — no key, or every key rate-limited."
            value={tavilyKey}
            onChange={setTavilyKey}
            placeholder="tvly-…"
            removeName="tavily_api_key"
            onSave={onSave}
          />
          <KeyField
            label="Keenable"
            configured={sysInfo.has_keenable_key}
            note="Used only when Gemini search can't answer, and after Tavily if a Tavily key is set. Search requests are logged under Keenable's default data policy; only an Enterprise zero-data-retention agreement differs."
            value={keenableKey}
            onChange={setKeenableKey}
            placeholder="Keenable API key"
            removeName="keenable_api_key"
            onSave={onSave}
          />
        </Group>
      )}
      {!IS_MOBILE && (
        <Group title="Voice and places">
          <KeyField
            label="ElevenLabs"
            configured={sysInfo.has_elevenlabs_key}
            note="Premium text-to-speech."
            value={elevenKey}
            onChange={setElevenKey}
            placeholder="ElevenLabs API key"
          />
          <KeyField
            label="Google Maps"
            configured={sysInfo.has_google_maps_key || sysInfo.places_source === "google"}
            status={
              !sysInfo.has_google_maps_key && sysInfo.places_source === "google"
                ? "Via Vertex"
                : undefined
            }
            note={
              sysInfo.places_source === "google"
                ? "Accurate nearby places and distances. Active."
                : "Accurate nearby places and distances, instead of OpenStreetMap. On Vertex, enabling “Places API (New)” in your project is enough."
            }
            value={mapsKey}
            onChange={setMapsKey}
            placeholder="AIza…"
          />
        </Group>
      )}
    </>
  );

  const voicePage = (
    <>
      <Group>
        {IS_MOBILE ? (
          <>
            <Toggle
              label="“Hey Jarvis” wake word"
              checked={wakeWordOn}
              onChange={setWakeWordOn}
              hint="Listens on the phone itself. Nothing is sent until it hears the wake word."
            />
            <Field label={`Wake word sensitivity: ${wakeSensitivity}`}>
              <input
                aria-label="Wake word sensitivity"
                type="range"
                min="0"
                max="100"
                step="5"
                value={wakeSensitivity}
                onChange={(event) => setWakeSensitivity(Number(event.target.value))}
                disabled={!wakeWordOn}
                style={{ width: "100%" }}
              />
              <p className="sp-desc">
                Higher catches quieter speech but can trigger more often. Lower is stricter.
                Default: 60. Applies when you save changes.
              </p>
            </Field>
            <Field label="Languages I speak">
              <select
                className="sp-input"
                aria-label="Languages I speak"
                value={speechLanguages}
                onChange={(e) => setSpeechLanguages(e.target.value)}
              >
                {SPEECH_LANGUAGE_OPTS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <p className="sp-desc">
                {SPEECH_LANGUAGE_OPTS.find((o) => o.value === speechLanguages)?.hint}
              </p>
            </Field>
            <Toggle
              label="Hands-free with earbuds"
              checked={handsFreeOn}
              onChange={setHandsFreeOn}
              hint="With earbuds or a headset in, talk over JARVIS to cut it off, and it listens longer after each reply. In the car, replies stay short."
            />
            <VoicePicker value={ttsVoice} onChange={setTtsVoice} />
            <div className="sp-field">
              <More label="Talk from any screen">
                Swipe down twice from the top of the screen, tap the pencil (Edit) and drag the
                “Talk to Jarvis” tile into your Quick Settings. One tap on it opens JARVIS over the
                app you are in, already listening. On a locked phone it asks you to unlock first.
              </More>
            </div>
            <div className="sp-field">
              <More>
                Needs microphone permission. Speech-to-text uses Cloud Speech-to-Text on Vertex, or
                Groq Whisper on Groq and Gemini. Replies are spoken by the phone&apos;s built-in
                text-to-speech.
              </More>
            </div>
          </>
        ) : (
          <Field label="Voice">
            <select className="sp-input" value={tts} onChange={(e) => setTts(e.target.value)}>
              {TTS_OPTS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {tts === "piper" && (
              <div className="sp-desc">
                Private and unlimited. The 60 MB voice downloads the first time JARVIS speaks.
              </div>
            )}
            {tts === "elevenlabs" &&
              (sysInfo.has_elevenlabs_key ? (
                <div className="sp-desc">
                  The most natural voice, but the free tier is about 10k characters a month.
                </div>
              ) : (
                <Warn>ElevenLabs needs a key. Add it in API keys.</Warn>
              ))}
          </Field>
        )}
        <div className="sp-field sp-row">
          <span className="sp-label">Wake phrase</span>
          <span className="sp-value">“Hey Jarvis”</span>
        </div>
      </Group>
      {IS_MOBILE && (
        <Group>
          <ActionRow
            icon="mic"
            title="Make JARVIS your phone's assistant"
            desc="In the screen that opens, set Digital assistant app to JARVIS. Your assistant gesture then pops JARVIS up over the app you're in, already listening, in place of your current assistant."
            onClick={() => void androidPlatform.system.control("assistant")}
          />
        </Group>
      )}
      {gestureControls && (
        <Group>
          <ActionRow
            icon="camera"
            title="Open activities"
            desc="Read, follow steps and set up gestures in the Activities workspace."
            onClick={() => (onOpenHandsFree ? onOpenHandsFree() : setPage("gestures"))}
          />
        </Group>
      )}
    </>
  );

  const automationPage = (
    <>
      <Group title="Autopilot">
        <Field
          label="Model"
          hint={
            sysInfo.autopilot_model_active
              ? `Drives multi-step browser and desktop tasks. Now using ${sysInfo.autopilot_model_active}.`
              : "Drives multi-step browser and desktop tasks. Leave blank for auto."
          }
        >
          <input
            type="text"
            className="sp-input sp-mono"
            value={autopilotModel}
            onChange={(e) => setAutopilotModel(e.target.value)}
            placeholder="auto, a model id, or ollama:llama3.1"
            spellCheck={false}
          />
        </Field>
        <Field
          label="Step reasoning"
          hint="Dynamic thinks harder on tricky steps. Off is quickest but picks worse moves on hard pages."
        >
          <select
            className="sp-input"
            value={autopilotThinking}
            onChange={(e) => setAutopilotThinking(e.target.value)}
          >
            <option value="dynamic">Dynamic (recommended)</option>
            <option value="off">Off</option>
          </select>
        </Field>
        <Toggle
          label="Look at screenshots when stuck"
          checked={autopilotVision}
          onChange={setAutopilotVision}
        />
      </Group>
      <Group title="Alerts">
        <Toggle
          label="Speak up about system load"
          checked={sysAlerts}
          onChange={setSysAlerts}
          hint="High CPU, full memory or a low battery. Agenda reminders and timers aren't affected."
        />
      </Group>
      <Group title="Status pill">
        <Toggle
          label="Show over other apps"
          checked={ovlEnabled}
          onChange={setOvlEnabled}
          hint="A small pill above the taskbar shows whether JARVIS is listening or working, with a stop button."
        />
        {ovlEnabled && (
          <Field label="Hide it in these apps">
            <div className="dirlist">
              {ovlApps.length === 0 && (
                <StateMessage variant="empty" icon="info" title="Shown in every app">
                  Add an app&apos;s process name, like chrome or code.
                </StateMessage>
              )}
              {ovlApps.map((a) => (
                <div key={a} className="dirlist-row">
                  <span className="dirlist-path" title={a}>
                    {a}
                  </span>
                  <button
                    className="dirlist-rm"
                    aria-label={`Show in ${a} again`}
                    onClick={() => removeApp(a)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
            </div>
            <div className="sp-inline">
              <input
                type="text"
                className="sp-input sp-mono"
                value={newApp}
                placeholder="chrome"
                onChange={(e) => setNewApp(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addApp()}
              />
              <button type="button" className="sp-btn" onClick={addApp}>
                Hide
              </button>
            </div>
          </Field>
        )}
      </Group>
    </>
  );

  const locationPage = (
    <Group>
      <div className="sp-field sp-row">
        <span className="sp-label">Current</span>
        <span className="sp-value">
          {pinnedLoc?.label ? pinnedLoc.label.split(",")[0] : "Automatic"}
        </span>
      </div>
      <Field
        label={pinnedLoc?.label ? "Pin somewhere else" : "Pin a place"}
        hint={
          IS_MOBILE
            ? "Uses GPS when allowed, otherwise your IP. Pin your area if weather or distances are off."
            : "Uses browser GPS or your IP. A pin overrides it everywhere. You can also say “set my location to…”."
        }
      >
        <div className="sp-inline">
          <input
            type="text"
            className="sp-input"
            value={locInput}
            placeholder="Powai, Mumbai"
            onChange={(e) => setLocInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && pinLocation()}
          />
          <button
            type="button"
            className="sp-btn"
            onClick={pinLocation}
            disabled={!locInput.trim()}
          >
            Pin
          </button>
        </div>
        {pinnedLoc?.label && (
          <button
            type="button"
            className="sp-link"
            onClick={() => onSetLocation && onSetLocation({ clear: true })}
          >
            Go back to automatic
          </button>
        )}
      </Field>
    </Group>
  );

  const linkedPage = (
    <Group title="Your PC">
      {IS_MOBILE && onPair && (
        <ActionRow
          icon="monitor"
          title="Pair a PC or set up your TV"
          desc="Scan your Windows PC's code, or find your Android TV on this Wi-Fi."
          onClick={onPair}
        />
      )}
      <Toggle
        label="Let my PC ask this phone to do things"
        checked={pcCommands}
        onChange={setPcCommands}
        hint="“Set an alarm on my phone”, said at the PC or sent to it on WhatsApp (also from a number you allowed there): alarms, timers, reminders, the flashlight, ringer, Do Not Disturb, volume and music. Never messages or calls anyone, and never reads the phone. JARVIS needs to be open, or recently used, to answer."
      />
      {IS_MOBILE && <PcToolsSettings pcTools={pcTools} pcState={pcState} />}
      {IS_MOBILE && deviceLink && <DeviceLinkSettings deviceLink={deviceLink} pcState={pcState} />}
    </Group>
  );

  // WhatsApp on this phone (WhatsAppInbox.kt): answers listed contacts through
  // WhatsApp's own notifications, e.g. while the PC is off.
  const whatsappGroup = (
    <Group title="WhatsApp on this phone">
      <Field
        label="Answer WhatsApp here"
        hint="Messages that start with “Jarvis” from the contacts below get an answer through WhatsApp's notification, with nothing opening on screen. With your PC's WhatsApp on too, “when my PC is offline” lets the PC answer while this phone is connected to it."
      >
        <select className="sp-input" value={waMode} onChange={(e) => setWaMode(e.target.value)}>
          <option value="off">Off</option>
          <option value="pc_off">When my PC is offline</option>
          <option value="always">Always</option>
        </select>
      </Field>
      {waMode !== "off" && (
        <>
          <Field
            label="Who may command JARVIS"
            hint="Contact names exactly as saved, or numbers, separated by commas. Groups and everyone else are ignored."
          >
            <textarea
              className="sp-input"
              rows={2}
              value={waAllowed}
              placeholder="My work number, +91 98765 43210"
              onChange={(e) => setWaAllowed(e.target.value)}
              spellCheck={false}
            />
          </Field>
          {sysInfo.wa_access === false && (
            <div className="sp-field">
              <Warn>JARVIS needs notification access to see WhatsApp messages.</Warn>
              <button
                type="button"
                className="sp-btn"
                onClick={() => void requestNotificationAccess()}
              >
                Turn on notification access
              </button>
            </div>
          )}
          <div className="sp-field">
            <More label="Talking to JARVIS from your own WhatsApp">
              WhatsApp never notifies you about your own messages, so your “Message yourself” chat
              can&apos;t reach JARVIS on this phone (the PC&apos;s linked WhatsApp can). To chat
              with it here, give JARVIS its own number — WhatsApp Business with a second number on
              this phone works — and list your main number above. JARVIS answers only while Android
              lets it run: when it has been in the background a while, a “tap to run” notification
              appears instead, and opening JARVIS answers it (or, with “Answer with JARVIS closed”
              on, the phone answers simple requests itself). It can set alarms, timers and
              reminders, flip the phone&apos;s switches, play music and look things up — it never
              messages anyone else or reads your phone.
            </More>
          </div>
        </>
      )}
    </Group>
  );

  // Telegram on this phone (TelegramBot.kt): the user's own bot, read natively by
  // long-polling. Someone not allowed who writes is listed here to allow — that's how
  // the user's own account is paired without looking its id up.
  const telegramStatus =
    {
      ok: sysInfo.telegram_bot ? `Connected as @${sysInfo.telegram_bot}` : "Connected",
      unauthorized: "Token refused",
      conflict: "In use elsewhere",
      offline: "Can't reach Telegram",
      no_token: "Not set",
    }[sysInfo.telegram_state] || undefined;
  const telegramIds = telegramAllowed.split(/[^0-9]+/).filter(Boolean);
  const telegramAsked = (sysInfo.telegram_strangers || []).filter(
    (s) => !telegramIds.includes(String(s.id)),
  );
  const telegramGroup = IS_MOBILE && (
    <Group title="Telegram">
      <Toggle
        label="Answer my Telegram bot"
        checked={telegramOn}
        onChange={setTelegramOn}
        hint="Messages to your own Telegram bot from the accounts below get an answer in that chat. JARVIS can set alarms, timers and reminders, flip the phone's switches, play music and look things up — it never messages anyone else or reads your phone."
      />
      {telegramOn && (
        <>
          <KeyField
            label="Bot token"
            configured={sysInfo.has_telegram_token}
            status={telegramStatus}
            note="In Telegram, message @BotFather, send /newbot, and paste the token it gives you. It's kept in Android's secure storage."
            value={telegramToken}
            onChange={setTelegramToken}
            placeholder="123456789:AA…"
            removeName="telegram_bot_token"
            onSave={onSave}
          />
          {sysInfo.telegram_state === "unauthorized" && (
            <Warn>Telegram refused this token. Get a new one from @BotFather (/token).</Warn>
          )}
          {sysInfo.telegram_state === "conflict" && (
            <Warn>
              Another program is reading this bot&apos;s messages. Stop it, or give JARVIS a bot of
              its own.
            </Warn>
          )}
          <Field
            label="Who may command JARVIS"
            hint="Telegram user ids, separated by commas. Write to your bot from your own account and it appears below to allow. Groups and everyone else are ignored."
          >
            <textarea
              className="sp-input"
              rows={2}
              value={telegramAllowed}
              placeholder="123456789"
              onChange={(e) => setTelegramAllowed(e.target.value)}
              spellCheck={false}
            />
          </Field>
          {telegramAsked.length > 0 && (
            <div className="sp-field">
              <div className="sp-label">Asked to use JARVIS</div>
              {telegramAsked.map((s) => (
                <div key={s.id} className="sp-asked">
                  <span>
                    {s.name} <span className="sp-desc">· id {s.id}</span>
                  </span>
                  <button
                    type="button"
                    className="sp-btn"
                    onClick={() => setTelegramAllowed([...telegramIds, String(s.id)].join(", "))}
                  >
                    Allow
                  </button>
                </div>
              ))}
              <div className="sp-desc">Allow only accounts you know, then save.</div>
            </div>
          )}
          <div className="sp-field">
            <More label="How the Telegram bot works">
              JARVIS reads your bot over a secure connection Telegram keeps open, from this phone —
              no server of ours sits in between. It answers only while Android lets it run: when it
              has been in the background a while, a “tap to run” notification appears instead, and
              opening JARVIS answers it. With the wake word on, JARVIS keeps running and notices
              messages at once; otherwise it looks at least every 15 minutes. A message older than
              15 minutes when JARVIS sees it isn&apos;t run, and its sender is told so.
            </More>
          </div>
        </>
      )}
    </Group>
  );

  // Answering with JARVIS closed (BackgroundTurn.kt, MASTERPLAN idea 1): the phone plans
  // simple requests itself, through the Rust core's strict planner. Off by default.
  const closedGroup = IS_MOBILE && (waMode !== "off" || telegramOn) && (
    <Group title="When JARVIS is closed">
      <Toggle
        label="Answer with JARVIS closed"
        checked={bgAnswer}
        onChange={setBgAnswer}
        hint="When Android has paused JARVIS, the phone answers WhatsApp and Telegram requests itself instead of waiting for you to open JARVIS. It can only flip the phone's switches, set the volume, a timer, an alarm or a reminder, and tell the time, the date or the weather; anything else still waits for you. It uses your model keys, the same as a chat. Applies when you save changes."
      />
    </Group>
  );

  const calendarPage = (
    <Group>
      <Toggle
        label="Add agenda items to my phone's calendar"
        checked={calendarSync}
        onChange={(on) => {
          setCalendarSync(on);
          // Ask here, not mid-action: at the moment JARVIS is adding an
          // event it is also launching the calendar, and the permission
          // dialog would lose that race.
          if (on) void requestCalendarPermission();
        }}
        hint="Items show up in Google Calendar and on your other devices. Turn off to keep the agenda inside JARVIS."
      />
      {IS_MOBILE && <AlarmClashSetting />}
      <div className="sp-field">
        <More label="If you decline calendar permission">
          JARVIS opens the calendar&apos;s own new-event screen instead, so you can still add the
          item yourself.
        </More>
      </div>
    </Group>
  );

  const filesPage = IS_MOBILE ? (
    <Group>
      <div className="sp-field sp-row">
        <span className="sp-label">Folder</span>
        <span className="sp-value sp-mono">{grantedFolder ? grantedFolder.name : "None"}</span>
      </div>
      <Field hint="JARVIS can list this folder and read the text files in it. It can never write, move or delete anything.">
        <button type="button" className="sp-btn" onClick={chooseFolder}>
          {grantedFolder ? "Change folder" : "Choose folder"}
        </button>
      </Field>
    </Group>
  ) : (
    <>
      <Group title="Where JARVIS saves things">
        <Field hint="Images, recordings and documents go into subfolders here.">
          <input
            type="text"
            className="sp-input sp-mono"
            value={storageDir}
            onChange={(e) => setStorageDir(e.target.value)}
            placeholder="C:\Users\you\Jarvis"
            spellCheck={false}
          />
        </Field>
      </Group>
      <Group title="Folders JARVIS can read">
        <Field hint="It can list these and read files inside, asking you each time. It can never run, write, move or delete anything.">
          <div className="dirlist">
            {dirs.length === 0 && (
              <StateMessage variant="empty" icon="folder" title="No folders yet">
                Add one to let JARVIS read files from it.
              </StateMessage>
            )}
            {dirs.map((d) => (
              <div key={d} className="dirlist-row">
                <span className="dirlist-path" title={d}>
                  {d}
                </span>
                <button
                  className="dirlist-rm"
                  aria-label={`Remove ${d}`}
                  onClick={() => removeDir(d)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
          </div>
          <div className="sp-inline">
            <input
              type="text"
              className="sp-input sp-mono"
              value={newDir}
              placeholder="C:\Users\you\Documents"
              onChange={(e) => setNewDir(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addDir()}
              spellCheck={false}
            />
            <button type="button" className="sp-btn" onClick={addDir}>
              Add
            </button>
          </div>
        </Field>
      </Group>
    </>
  );

  const skillsPage = (
    <>
      <Group title="Import a skill">
        <Field label="Choose skill file">
          <input
            aria-label="Choose skill file"
            className="sp-input"
            type="file"
            accept=".md,.markdown,.txt,.json,text/markdown,text/plain,application/json"
            onChange={importSkill}
            disabled={importingSkill}
          />
          <p className="sp-desc">
            Import English instructions from Markdown, text or JSON. Skills are saved immediately on
            this device. Review each import before enabling it.
          </p>
          <p className="sp-desc">
            Optional keywords limit a skill to matching requests. Without keywords, an enabled skill
            provides general guidance. Up to three matching skills are used per request.
          </p>
          <a
            className="sp-link"
            href={
              "data:text/markdown;charset=utf-8," +
              encodeURIComponent(
                "---\nname: Research Helper\ndescription: Compare reliable sources\nkeywords: research, sources\n---\nPrefer primary sources. State uncertainty and cite your sources.",
              )
            }
            download="jarvis-skill-template.md"
          >
            Download example skill
          </a>
          {skillMessage && (
            <p className="sp-desc" role="status" aria-live="polite">
              {skillMessage}
            </p>
          )}
        </Field>
      </Group>
      <Group title={`Your skills (${skills.length})`}>
        {!skills.length ? (
          <StateMessage icon="spark" title="No custom skills yet">
            Import a skill for a reusable writing style, research method or checklist.
          </StateMessage>
        ) : (
          skills.map((skill) => (
            <div className="skill-entry" key={skill.id}>
              <div className="skill-entry-info">
                <div className="sp-label">{skill.name}</div>
                <div className="sp-desc">{skill.description || skill.sourceName}</div>
                <div className="sp-desc">
                  {skill.keywords.length
                    ? `Keywords: ${skill.keywords.join(", ")}`
                    : "General guidance"}
                </div>
                <details>
                  <summary>Review instructions</summary>
                  <pre>{skill.content}</pre>
                </details>
                <label className="sp-check">
                  <input
                    type="checkbox"
                    checked={skill.enabled}
                    onChange={(event) =>
                      changeSkills(
                        skills.map((item) =>
                          item.id === skill.id ? { ...item, enabled: event.target.checked } : item,
                        ),
                      )
                    }
                  />
                  Use this skill
                </label>
              </div>
              <button
                type="button"
                className="dirlist-rm"
                aria-label={`Remove skill ${skill.name}`}
                onClick={() => changeSkills(skills.filter((item) => item.id !== skill.id))}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))
        )}
      </Group>
      <Group title="About skills">
        <p className="sp-desc">
          Skills guide replies; they do not add tools or permissions. Imported scripts are never
          executed. Up to 50 skills are stored locally, with 12,000 instruction characters per
          skill.
        </p>
      </Group>
    </>
  );

  const diagnosticsPage = (
    <>
      {IS_MOBILE && (
        <Group title="Ecosystem beta">
          <Toggle
            label="Foundation preview"
            checked={sysInfo.ecosystem_beta === true}
            onChange={(value) => void onSave({ ecosystem_beta: value })}
            hint="Enables conversation task cards, Ecosystem Health and private diagnostics. Device acceptance is pending; later milestones remain unavailable."
          />
        </Group>
      )}
      {IS_MOBILE && (
        <Group title="Updates">
          {updater && <UpdateSettings updater={updater} onCloseSettings={onClose} />}
          <Toggle
            label="Include beta updates"
            checked={sysInfo.update_channel === "beta"}
            onChange={(value) => void onSave({ update_channel: value ? "beta" : "stable" })}
            hint="Stable is the default. Beta also checks prereleases; installing remains your choice. Existing installers and app data are retained."
          />
        </Group>
      )}
      {IS_MOBILE && sysInfo.ecosystem_beta === true && (
        <EcosystemHealth
          sysInfo={sysInfo}
          pcState={pcState || "idle"}
          pcVersion={pcVersion}
          tasks={tasks}
          onNavigate={setPage}
          onPair={onPair}
          onTest={onRepairSetup}
        />
      )}
      <Group title="Now">
        <div className="sp-field sp-row">
          <span className="sp-label">Provider</span>
          <span className="sp-value">
            {PROVIDER_NAME[sysInfo.provider_mode || sysInfo.provider] ||
              sysInfo.provider_mode ||
              sysInfo.provider}
          </span>
        </div>
        {sysInfo.ram != null && (
          <div className="sp-field sp-row">
            <span className="sp-label">Memory available</span>
            <span className="sp-value sp-mono">{sysInfo.ram} GB</span>
          </div>
        )}
      </Group>
      <Group title={IS_MOBILE ? "Connection" : "Components"}>
        <Field
          hint={
            IS_MOBILE
              ? "Checks the network and whether your keys can reach Groq and Gemini."
              : "Re-downloads the browser engine, speech model or voice if a feature says it needs setup. Progress shows on the main screen."
          }
        >
          <button
            type="button"
            className="sp-btn"
            onClick={() => {
              if (onRepairSetup) onRepairSetup();
              onClose();
            }}
            disabled={!onRepairSetup}
          >
            {IS_MOBILE ? "Run connection test" : "Repair components"}
          </button>
        </Field>
      </Group>
      {IS_MOBILE && (
        <SelfTestGroup onRun={onSelfTest} sysInfo={sysInfo} pcState={pcState} onPhone />
      )}
      {IS_MOBILE && <IntentLogGroup />}
    </>
  );

  /* ── Index: every page with its live readout ── */

  const keyFlags = IS_MOBILE
    ? [
        "vertex_sa",
        "groq_key",
        "gemini_key",
        "openrouter_key",
        "nvidia_key",
        "mistral_key",
        "tavily_key",
        "keenable_key",
      ]
    : ["groq_key", "gemini_key", "elevenlabs_key", "google_maps_key"];
  const keyCount = keyFlags.filter((k) => sysInfo[`has_${k}`]).length;
  const rankedCount = sysInfo.routing?.models?.length ?? 0;
  const restingCount = quota.snapshot().benched?.length ?? 0;

  // tone: "on" = configured/active, "off" = inactive, "warn" = needs attention.
  // Every page; the nav groups them below.
  const pages = [
    [
      {
        id: "models",
        title: "Intelligence",
        icon: "spark",
        desc: "Where JARVIS thinks, and with which model.",
        words: "model provider llm vertex gemini groq auto level",
        value: model !== "auto" ? model : PROVIDER_NAME[providerMode] || providerMode,
        tone: "on",
        body: modelsPage,
      },
      IS_MOBILE && {
        id: "skills",
        title: "Skills",
        icon: "spark",
        desc: "Import, review and enable reusable English guidance.",
        words: "skills import upload markdown json instructions",
        value: `${skills.filter((skill) => skill.enabled).length} enabled`,
        tone: skills.some((skill) => skill.enabled) ? "on" : "off",
        body: skillsPage,
      },
      {
        id: "routing",
        title: "Routing & Quota",
        icon: "route",
        desc: "How requests are spread across your models and keys.",
        words: "rate limit benched rank quota",
        value: restingCount
          ? `${restingCount} resting`
          : rankedCount
            ? `${rankedCount} ranked`
            : "Not ranked",
        tone: restingCount ? "warn" : rankedCount ? "on" : "off",
        body: routingPage,
      },
      {
        id: "keys",
        title: "API Keys",
        icon: "key",
        desc: IS_MOBILE
          ? "Credentials for model providers. Encrypted on this phone."
          : "Credentials for model providers and services.",
        words: "groq gemini openrouter nvidia mistral tavily keenable credentials",
        value: keyCount ? `${keyCount} connected` : "None",
        tone: keyCount ? "on" : "warn",
        body: keysPage,
      },
    ],
    [
      {
        id: "voice",
        title: "Voice",
        icon: "volume",
        desc: "How JARVIS sounds, wakes up and speaks up on its own.",
        words:
          "wake word speech tts hey jarvis mic microphone assistant gesture digital assistant earbuds headphones headset bluetooth hands-free car driving",
        value: IS_MOBILE
          ? wakeWordOn
            ? "Wake word on"
            : "Wake word off"
          : TTS_OPTS.find((o) => o.value === tts)?.short || tts,
        tone: (IS_MOBILE ? wakeWordOn : tts !== "off") ? "on" : "off",
        body: voicePage,
      },
      gestureControls && {
        id: "gestures",
        title: "Activities & gestures",
        icon: "camera",
        desc: "Control JARVIS with your hands. Try a pose, practice and choose its action.",
        words:
          "hand gesture camera practice motion hands free recognition poses read reading steps activities",
        value: gestureControls.status.running ? "Camera on" : "Camera off",
        tone: gestureControls.status.running ? "on" : "off",
        body: <GestureControls controls={gestureControls} onOpen={onOpenHandsFree} />,
      },
      // One tap through everything the phone's setup depends on (brain/setupCheck.ts).
      IS_MOBILE && {
        id: "doctor",
        title: "Check my setup",
        icon: "check",
        desc: "Find what's stopping JARVIS from working, and fix it.",
        words: "doctor check setup problems fix permissions troubleshoot not working broken",
        value: "",
        tone: null,
        body: (
          <SetupCheck
            sysInfo={sysInfo}
            pcState={pcState || "idle"}
            onNavigate={setPage}
            onPair={onPair}
            onTest={onRepairSetup}
          />
        ),
      },
      // The phone's brain reads it; the desktop's Python brain has its own memory.
      IS_MOBILE && {
        id: "about",
        title: "About you",
        icon: "user",
        desc: "What JARVIS knows about you, and its personality.",
        words: "about me profile personality soul tone name preferences character",
        value: "",
        tone: null,
        body: <AboutYou />,
      },
      onOpenCustomize && {
        id: "interface",
        title: "Interface",
        icon: "layout",
        desc: "The home screen's look and layout.",
        words: "home screen customize theme iron man look cards top bar toolbar header buttons",
        value: "",
        tone: null,
        body: (
          <Group title="Home screen">
            <ActionRow
              icon="palette"
              title="Customize the home screen"
              desc="Theme, colours, Modern or Iron Man, background, and which cards show."
              onClick={onOpenCustomize}
            />
            {IS_MOBILE && (
              <ActionRow
                icon="layout"
                title="Edit top bar"
                desc="Choose buttons, their order, status and labels."
                onClick={onOpenCustomize}
              />
            )}
          </Group>
        ),
      },
      !IS_MOBILE && {
        id: "automation",
        title: "Autopilot",
        icon: "cursor",
        desc: "The operator that drives the browser and desktop for multi-step tasks.",
        words: "operator browser desktop agent",
        value: autopilotModel.trim() || "Auto",
        tone: "on",
        body: automationPage,
      },
      {
        id: "location",
        title: "Location",
        icon: "pin",
        desc: "Where you are, for the weather and places nearby.",
        words: "city gps pin weather",
        value: pinnedLoc?.label ? pinnedLoc.label.split(",")[0] : "Automatic",
        tone: "on",
        body: locationPage,
      },
      {
        id: "calendar",
        title: "Calendar",
        icon: "calendar",
        desc: "Your agenda, and whether it syncs with the phone's calendar.",
        words: "agenda events sync",
        value: calendarSync ? "Syncing" : "In app only",
        tone: calendarSync ? "on" : "off",
        body: calendarPage,
      },
      IS_MOBILE && {
        id: "linked",
        title: "Devices",
        icon: "phone",
        desc: "Your PC, your TV, WhatsApp, Telegram and what you missed.",
        words:
          "pc windows whatsapp telegram bot paired remote tv television pair missed notifications log mcp server servers",
        value:
          waMode !== "off" && telegramOn
            ? "WhatsApp, Telegram"
            : waMode !== "off"
              ? "WhatsApp on"
              : telegramOn
                ? "Telegram on"
                : pcCommands
                  ? "PC can ask"
                  : "Off",
        tone: pcCommands || waMode !== "off" || telegramOn ? "on" : "off",
        body: (
          <>
            {linkedPage}
            <McpSettings mcp={mcp} />
            {whatsappGroup}
            {telegramGroup}
            {closedGroup}
            <EventLogSettings />
          </>
        ),
      },
      {
        id: "files",
        title: "Files",
        icon: "folder",
        desc: "Where JARVIS keeps files, and what it may read.",
        words: "storage folder documents",
        value: IS_MOBILE
          ? grantedFolder?.name || "No folder"
          : `${dirs.length} folder${dirs.length === 1 ? "" : "s"}`,
        tone: (IS_MOBILE ? grantedFolder : dirs.length) ? "on" : "off",
        body: filesPage,
      },
    ],
    [
      {
        id: "diagnostics",
        title: "Ecosystem Health",
        icon: "wrench",
        desc: "Connections, permissions, readiness and private diagnostics.",
        words:
          "health diagnostics permissions background compatibility version debug self-test self test intent log update updates beta logs export report",
        value: "",
        tone: null,
        body: diagnosticsPage,
      },
    ],
  ]
    .flat()
    .filter(Boolean);
  // The desktop's Settings groups, in its order; the phone's are MOBILE_SECTIONS.
  const byId = Object.fromEntries(pages.map((pg) => [pg.id, pg]));
  const sections = (
    IS_MOBILE
      ? MOBILE_SECTIONS
      : [
          ["Intelligence", ["models", "keys", "routing", "automation", "skills"]],
          ["Experience", ["voice", "gestures", "interface", "files", "location", "calendar"]],
          ["Connections", ["linked"]],
          ["System", ["diagnostics"]],
        ]
  )
    .map(([label, ids]) => ({ label, items: ids.map((id) => byId[id]).filter(Boolean) }))
    .filter((g) => g.items.length);

  const current = pages.find((p) => p.id === page);
  const q = query.trim().toLowerCase();
  const shownSections = q
    ? sections
        .map((g) => ({
          ...g,
          items: g.items.filter((p) => `${p.title} ${p.desc} ${p.words}`.toLowerCase().includes(q)),
        }))
        .filter((g) => g.items.length)
    : sections;
  const drilled = !wide && current;

  return (
    <div className="settings-overlay" onClick={requestClose}>
      <div
        className={`sp ${wide ? "sp--wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sp-hdr">
          {drilled ? (
            <button type="button" className="sp-back" onClick={() => setPage(null)}>
              <Icon name="chevronLeft" size={18} />
              <span>Settings</span>
            </button>
          ) : (
            <h2 className="sp-title">Settings</h2>
          )}
          <button
            type="button"
            className="sp-close"
            onClick={requestClose}
            aria-label="Close settings"
          >
            <Icon name="close" size={18} />
          </button>
        </header>

        {/* On the phone each page starts at the top, not at the index's scroll. */}
        <div className="sp-body" key={wide ? "wide" : page || "index"}>
          {(wide || !current) && (
            <nav className="sp-nav" aria-label="Settings sections">
              <label className="sp-search sp-nav-search">
                <Icon name="search" size={16} />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search settings…"
                  aria-label="Search settings"
                />
              </label>
              {shownSections.length === 0 && (
                <p className="sp-none">No setting matches “{query}”.</p>
              )}
              {shownSections.map((group) => {
                // Search shows matching Advanced pages without the fold.
                const fold = IS_MOBILE && group.label === "Advanced" && !q;
                return (
                  <div className="sp-nav-block" key={group.label || "main"}>
                    {group.label && !fold && <div className="sp-nav-label">{group.label}</div>}
                    <div className="sp-nav-group">
                      {fold && (
                        <button
                          type="button"
                          className="sp-nav-row"
                          aria-expanded={advancedOpen}
                          onClick={() => setAdvancedOpen((open) => !open)}
                        >
                          <Icon name="settings" size={18} className="sp-nav-ico" />
                          <span className="sp-nav-title">Advanced</span>
                          <Icon
                            name={advancedOpen ? "chevronUp" : "chevronDown"}
                            size={16}
                            className="sp-nav-chev"
                          />
                        </button>
                      )}
                      {(!fold || advancedOpen) &&
                        group.items.map((p) => (
                          <button
                            type="button"
                            key={p.id}
                            className={`sp-nav-row ${p.id === page ? "is-current" : ""}`}
                            aria-current={p.id === page ? "page" : undefined}
                            onClick={() =>
                              p.id === "gestures" && onOpenHandsFree
                                ? onOpenHandsFree()
                                : setPage(p.id)
                            }
                          >
                            <Icon name={p.icon} size={18} className="sp-nav-ico" />
                            <span className="sp-nav-title">{p.title}</span>
                            {p.value && (
                              <span
                                className={`sp-readout ${p.tone ? `sp-readout--${p.tone}` : ""}`}
                              >
                                {p.value}
                              </span>
                            )}
                            {!wide && (
                              <Icon name="chevronRight" size={16} className="sp-nav-chev" />
                            )}
                          </button>
                        ))}
                    </div>
                  </div>
                );
              })}
            </nav>
          )}
          {current && (
            <div className="sp-page" key={current.id}>
              {current.id !== "gestures" && <h2 className="sp-page-title">{current.title}</h2>}
              {current.id !== "gestures" && current.desc && (
                <p className="sp-page-desc">{current.desc}</p>
              )}
              {current.body}
            </div>
          )}
        </div>

        <footer className="sp-foot">
          <span className="sp-foot-note" aria-live="polite">
            {saveError ||
              (closeArmed && dirty
                ? "Unsaved changes — close again to discard them, or save"
                : dirty
                  ? "Unsaved changes"
                  : "")}
          </span>
          <button
            type="button"
            className={`sp-btn ${dirty ? "sp-btn--primary" : ""}`}
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
        </footer>
      </div>
    </div>
  );
}
