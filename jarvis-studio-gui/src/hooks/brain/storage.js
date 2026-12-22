/* What useBrain keeps in WebView storage, and the config shapes derived from it.
 *
 * Pure, non-hook: the storage keys and the one `kv`, the public config record (its
 * secrets live in Android Keystore, configSecrets.ts), the terminal's command log,
 * the paired PC and TV records with their sanitizers, and the stored config → the
 * BrainConfig the brain reads and the per-provider model list Settings shows.
 */

import { invoke } from "@tauri-apps/api/core";
import { makeKV, readJson, writeJson } from "../../brain/memory/store";
import { resolveBrainConfig } from "../../brain/resolveConfig";
import { normMac, tvAddresses } from "../../brain/remote/tv";
import { isDead as isModelDead } from "../../brain/providers/catalog";
import { loadAndAccumulateLegacyConfig, savePublicConfig } from "../../brain/configSecrets";
import { keystoreTokens } from "../../brain/remote/mcp";

const CONFIG_KEY = "jarvis.android.config.v1";
const PC_KEY = "jarvis.android.pc.v1";
export const TV_KEY = "jarvis.android.tv.v1";
// The PC's network adapters for Wake-on-LAN, from its signed auth.ready. Kept apart
// from PC_KEY: rewriting the pairing record would rebuild (and reconnect) the link.
export const PC_WAKE_KEY = "jarvis.android.pcwake.v1";
// "1" when the link to the PC was up as JARVIS last knew (useWhatsApp).
export const PC_UP_KEY = "jarvis.android.pcup.v1";
// The chosen Google Cast device (brain/remote/cast.ts): its id, name and last address.
export const CAST_KEY = "jarvis.android.cast.v1";
// The last share from another app this WebView handled (ShareInbox.kt boot:seq).
export const SHARE_KEY = "jarvis.android.share.v1";
// One memory with the PC (brain/memory/sync.ts): which PC, when this phone last sent
// (phone clock), and the PC's cursor from its last reply (PC clock).
export const MEMORY_SYNC_KEY = "jarvis.android.memorysync.v1";
const COMMANDS_KEY = "jarvis.android.commands.v1";

// WhatsApp on the phone (brain/whatsapp.ts): when JARVIS answers commands itself.
export const WA_MODES = new Set(["off", "pc_off", "always"]);

export const kv = makeKV();

export const pendingLegacyConfigSecrets = {};

export const nativeConfigSecretBridge = {
  get: (name) => invoke("plugin:phone|config_secret_get", { name }),
  set: (name, value) => invoke("plugin:phone|config_secret_set", { name, value }),
  delete: (name) => invoke("plugin:phone|config_secret_delete", { name }),
};

// MCP servers' tokens (brain/remote/mcp.ts): Keystore, the same bridge, names mcpToken_<id>.
export const nativeMcpTokens = keystoreTokens(invoke);

export function loadStored() {
  return loadAndAccumulateLegacyConfig(kv, CONFIG_KEY, pendingLegacyConfigSecrets, {});
}
export function saveStored(cfg) {
  savePublicConfig(kv, CONFIG_KEY, cfg);
}

export function loadCommands() {
  return readJson(kv, COMMANDS_KEY, []);
}
export function saveCommands(list) {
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

// A Cast device's name comes from the device (untrusted): printable text only, capped.
function castText(v, max) {
  return [...String(v ?? "")]
    .filter((c) => {
      const n = c.codePointAt(0) ?? 0;
      return n >= 0x20 && n !== 0x7f && n !== 0x2028 && n !== 0x2029;
    })
    .join("")
    .trim()
    .slice(0, max);
}

// The chosen Cast device. Its address must be a literal IP (CastClient.kt only opens a
// Cast socket to a private LAN address; a hostname is refused there anyway).
export function sanitizeCastConfig(value) {
  const id = String(value?.id ?? "").trim();
  const host = String(value?.host ?? "").trim();
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return null;
  const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const ipv6 = /^[0-9A-Fa-f:]{2,45}(%[A-Za-z0-9_.-]{1,16})?$/.test(host) && host.includes(":");
  if (!ipv4 && !ipv6) return null;
  const portNum = Number(value?.port);
  const port = Number.isInteger(portNum) && portNum > 0 && portNum < 65536 ? portNum : 8009;
  const name = castText(value?.name, 60);
  const model = castText(value?.model, 60);
  return { id, host, port, name: name || model || "Cast device", ...(model ? { model } : {}) };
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
export function loadPcConfig() {
  return loadPcConfigFromStore(kv);
}
export function savePcConfig(cfg) {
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
export function reachableModels(ranked = []) {
  return PICKER_ORDER.map((provider) => ({
    provider,
    models: ranked
      .filter((m) => m.provider === provider && !isModelDead(provider, m.model))
      .map((m) => m.model),
  })).filter((g) => g.models.length > 0);
}

// Stored keys → BrainConfig (tier follows provider_mode + selected model).
export function toBrainConfig(stored) {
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
