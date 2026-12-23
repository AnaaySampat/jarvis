/* Settings ▸ Models: which models each key reaches (discovery), the pooled free
 * providers' live catalogs, smart routing's ranking (brain/modelRanker.ts) with its
 * Re-rank button — the only place the search-grounded estimate runs (CLAUDE.md
 * rule 13) — and Repair's connection self-test. */

import { useCallback, useEffect, useState } from "react";
import { discoverModels } from "../../brain/providers/models";
import { refreshCatalog } from "../../brain/providers/catalog";
import {
  estimateUnknown as estimateUnknownModels,
  subscribe as subscribeRanking,
  summary as rankingSummary,
} from "../../brain/modelRanker";
import { resolveAmbientLocation } from "../../brain/platform/ambient";

export function useModels({ stored, secretsReady, pushWarning }) {
  // Per-key discovered models for the Settings dropdown (sysInfo.available_models).
  const [availableModels, setAvailableModels] = useState([]);
  // Smart routing's ranking (brain/modelRanker.ts) → sysInfo.routing for Settings.
  const [routing, setRouting] = useState(rankingSummary);
  useEffect(() => subscribeRanking(() => setRouting(rankingSummary())), []);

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
      lines.push("⚠ No API key yet — add one in Settings ▸ Models and keys.");
    }
    pushWarning(lines.join("   ·   "));
  }, [stored.geminiKey, stored.groqKey, stored.vertexSaJson, pushWarning]);

  return { availableModels, routing, refreshModels, rerankModels, repairSetup };
}
