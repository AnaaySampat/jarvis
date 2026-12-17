/* The user's config: the public record in WebView storage plus the secrets hydrated
 * from Android Keystore into React memory only, and Settings' writes to both
 * (`sendConfig`, the conversation-mode toggle). `storedRef` is the latest record for
 * code that runs outside a render (the brain's config getter, async turns). */

import { useCallback, useEffect, useRef, useState } from "react";
import * as quota from "../../brain/quota";
import { inTauri } from "../../brain/tools/httpClient";
import { normalizeWakeSensitivity, setWakeSensitivity } from "../../brain/platform/wakeword";
import { setSpeechVoice } from "../../brain/platform/webspeech";
import { SPEECH_LANGUAGES } from "../../brain/platform/stt";
import { CONFIG_SECRET_FIELDS, hydrateConfigSecrets } from "../../brain/configSecrets";
import {
  WA_MODES,
  loadStored,
  nativeConfigSecretBridge,
  pendingLegacyConfigSecrets,
  saveStored,
} from "./storage";

export function useStoredConfig(pushWarning) {
  const [stored, setStored] = useState(loadStored);
  const [secretsReady, setSecretsReady] = useState(() => !inTauri());
  const [conversationMode, setConversationMode] = useState(() =>
    Boolean(loadStored().conversationMode),
  );

  const hasKey = secretsReady && Boolean(stored.geminiKey || stored.groqKey || stored.vertexSaJson);

  // Replies are spoken in the voice chosen in Settings ("" = the engine's choice).
  useEffect(() => setSpeechVoice(stored.ttsVoice || ""), [stored.ttsVoice]);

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

  const storedRef = useRef(stored);
  useEffect(() => {
    storedRef.current = stored;
  }, [stored]);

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
        ["keenableKey", "keenable_api_key"],
        ["telegramToken", "telegram_bot_token"],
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
        if (typeof cfg.telegram_on === "boolean") next.telegramOn = cfg.telegram_on;
        if (typeof cfg.bg_answer === "boolean") next.bgAnswer = cfg.bg_answer;
        if (typeof cfg.telegram_allowed === "string")
          next.telegramAllowed = cfg.telegram_allowed.slice(0, 1_000);
        if (typeof cfg.wake_word === "boolean") next.wakeWord = cfg.wake_word;
        if (wakeSensitivity !== undefined) next.wakeSensitivity = wakeSensitivity;
        if (typeof cfg.tts_voice === "string") next.ttsVoice = cfg.tts_voice.slice(0, 200);
        if (SPEECH_LANGUAGES.includes(cfg.speech_languages))
          next.speechLanguages = cfg.speech_languages;
        if (typeof cfg.hands_free === "boolean") next.handsFree = cfg.hands_free;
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

  const setConversationModeOn = useCallback((on) => {
    const v = Boolean(on);
    setConversationMode(v);
    setStored((prev) => {
      const next = { ...prev, conversationMode: v };
      saveStored(next);
      return next;
    });
  }, []);

  return {
    stored,
    setStored,
    storedRef,
    secretsReady,
    hasKey,
    sendConfig,
    conversationMode,
    setConversationModeOn,
  };
}
