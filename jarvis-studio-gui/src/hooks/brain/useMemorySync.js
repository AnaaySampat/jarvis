/* The keyword memory store (memory/store.ts) as the user sees and shares it: the
 * Memory view (facts, playbooks, saved chats, learned phrasings, remembered contact picks and
 * the approvals list — remember/forget), one memory with the
 * paired PC (memory/sync.ts ↔ desktop memory_sync.py), and the nightly digest
 * (memory/digest.ts). Not the vector store or procedural learning (CLAUDE.md rule 8),
 * though playbooks are listed and forgotten from here. */

import { useCallback, useEffect, useState } from "react";
import { readJson, writeJson } from "../../brain/memory/store";
import { applyRemote, localChanges } from "../../brain/memory/sync";
import { digestDue, runDigest } from "../../brain/memory/digest";
import { armOvernight, collectOvernight, overnightNight } from "../../brain/memory/overnight";
import {
  atlasReadiness,
  listPlaybooks,
  removePlaybook,
} from "../../brain/memory/proceduralLearning";
import { qualifyingSuccesses } from "../../brain/memory/proceduralValidation";
import { describeWorkflow } from "../../brain/memory/demonstration";
import { CONFIRMATIONS, forgetPhrasing, listPhrasings } from "../../brain/learnedPhrasings";
import { directStep } from "../../brain/directCommands";
import { forgetApproval, usualApprovals } from "../../brain/memory/approvals";
import { forgetContactChoice, listContactChoices } from "../../brain/memory/contactChoices";
import { BRIEFING_SAVED, syncRoutineAlarms, wantsBriefing } from "../../brain/schedule/routines";
import { KEEP_PLACE, briefingPlace, syncModelPlan } from "../../brain/operator/modelPlan";
import { exchangeLessons } from "../../brain/lessonsNight";
import { forgetLesson, lessons } from "../../brain/proof";
import { toolActivity } from "../../brain/toolActivity";
import { benchFromNative } from "../../brain/ask";
import { LocationService } from "../../brain/tools/location";
import { inTauri } from "../../brain/tools/httpClient";
import { tempUnit, windUnit } from "../../brain/wmoCodes";
import { configReady } from "../../brain/config";
import { makeProvider } from "../../brain/providers";
import { MEMORY_SYNC_KEY, kv, toBrainConfig } from "./storage";

export function useMemorySync({
  memoryRef,
  pcRef,
  pcHostId,
  memorySyncExchangeRef,
  syncMemoryRef,
  memorySyncedRef,
  vertexSaJson,
  stored,
  storedRef,
  secretsReady,
  busyRef,
  listeningRef,
  pushWarning,
  removeChatActivity,
  refreshConversations,
}) {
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
        // A prose draft's own words; a recorded workflow keeps no prose, so its card
        // reads the steps back from the procedure (core memory.describe_workflow).
        steps: p.steps,
        lines: p.procedure.length ? describeWorkflow(p) : [],
        app: p.appLabel || p.app?.packageName || "",
        parameters: p.parameters,
        // What promotion counts: this revision, this app version range.
        verified: p.app ? qualifyingSuccesses(p).length : 0,
        runnable: Boolean(p.app && p.procedure.length),
        // App Atlas: the request a skill learned from a phone task answers, the step it
        // asks about first, and its shadow record ("matched you 4 of 5 times").
        template: p.atlas?.template || "",
        brink: p.brink?.label || "",
        atlas: p.atlas?.template ? atlasReadiness(p) : null,
        ts: p.savedAt,
      })),
      conversations: recents.map((r) => ({
        id: r.id,
        title: r.title,
        count: r.turns.length,
        ts: r.savedAt,
      })),
      // Phone only: the desktop's brain is the Python one.
      phrasings: listPhrasings().map((p) => ({
        id: p.phrase,
        said: p.said,
        does: directStep({ id: "learned", name: p.name, args: p.args }),
        learned: p.seen >= CONFIRMATIONS,
        ts: p.at,
      })),
      // Phone only: "which Priya" answers (memory/contactChoices.ts), offered "as before".
      choices: listContactChoices().map((c) => ({
        id: c.key,
        said: c.key,
        name: c.name,
        ts: c.at,
      })),
      // Phone only: what the nightly look at failed tasks suggested (brain/proof.ts).
      lessons: lessons().map((l) => ({
        id: l.id,
        where: l.app || toolActivity(l.action).title,
        line: l.line,
        model: l.route,
        because: l.because,
        state: l.state,
        ts: l.made,
      })),
      // Phone only: the approval ledger (memory/approvals.ts), a record JARVIS never acts on.
      approvals: usualApprovals().map((a) => ({
        id: a.id,
        label: a.label,
        yes: a.yes,
        no: a.no,
        streak: a.streak,
        ts: a.last,
      })),
      now: Date.now(),
    });
  }, [memoryRef]);
  // ── One memory with the PC (brain/memory/sync.ts, desktop memory_sync.py) ─────
  // Sent when the link comes up, every minute while it's up, and just after a memory
  // or routine change; the PC answers with its own changes (memory.synced, pcEvents.js).
  const syncMemory = useCallback(async () => {
    const pc = pcRef.current;
    const hostId = pcHostId;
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
  }, [pcHostId, pcRef, memorySyncExchangeRef, memoryRef]);
  const memorySynced = useCallback(
    async (data) => {
      const hostId = pcHostId;
      const pc = pcRef.current;
      if (!pc || !hostId || !data) return;
      const cursor = memorySyncExchangeRef.current.acknowledge(pc, hostId, data);
      if (!cursor) return;
      const changed = await applyRemote(data, memoryRef.current, vertexSaJson);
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
    [pcHostId, listMemory, vertexSaJson, pcRef, memorySyncExchangeRef, memoryRef],
  );
  useEffect(() => {
    syncMemoryRef.current = syncMemory;
    memorySyncedRef.current = memorySynced;
  }, [syncMemory, memorySynced, syncMemoryRef, memorySyncedRef]);
  useEffect(() => {
    const id = setInterval(() => void syncMemoryRef.current?.(), 60_000);
    return () => clearInterval(id);
  }, [syncMemoryRef]);

  // What the phone's own calls need with JARVIS closed: the keyless model plan (MASTERPLAN
  // F1) and the place a briefing takes its weather for. Handed over while JARVIS is open,
  // since swiping it away kills this page at once; again when it steps back (below), with
  // the day's waits.
  const handOver = useCallback(async () => {
    const wanted = wantsBriefing();
    // The place can take seconds. The plan goes first, and brings back the waits native
    // calls hit, so a request made as JARVIS opens doesn't ask a model that's spent.
    if (wanted) {
      await syncModelPlan(toBrainConfig(storedRef.current), KEEP_PLACE, benchFromNative);
    }
    const place = await briefingPlace(
      toBrainConfig(storedRef.current),
      wanted,
      (pinned) => new LocationService(pinned).coords(),
      () => ({ temp: tempUnit().param, wind: windUnit().param }),
    );
    // Read again: the place can take seconds, and a key may have changed meanwhile.
    return syncModelPlan(toBrainConfig(storedRef.current), place, benchFromNative);
  }, [storedRef]);
  useEffect(() => {
    // Before the keys are read the plan would be empty, and replace a good one.
    if (!secretsReady || !inTauri()) return undefined;
    const give = () =>
      void handOver().catch((err) => console.error("[Model plan] not handed over:", err));
    give();
    globalThis.addEventListener(BRIEFING_SAVED, give);
    return () => globalThis.removeEventListener(BRIEFING_SAVED, give);
  }, [secretsReady, stored, handOver]);

  // The nightly memory digest (brain/memory/digest.ts). On the phone it runs overnight
  // while charging (brain/memory/overnight.ts): each time JARVIS steps back, tonight's
  // call is handed to native code, and its reply is applied the next time JARVIS opens.
  // Otherwise — no charging night, or the app was restarted in between — the first idle
  // moment after 03:00 that JARVIS is open, one call on the active model. New facts
  // reach the PC with the next memory sync.
  useEffect(() => {
    if (!secretsReady) return undefined;
    let running = false;
    const learned = async (res) => {
      if (!res?.added.length) return;
      await listMemory();
      void syncMemoryRef.current?.();
    };
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const cfg = toBrainConfig(storedRef.current);
        const night = await collectOvernight(memoryRef.current, cfg.vertexServiceAccountJson);
        await learned(night.result);
        if (document.visibilityState !== "visible") {
          // About a minute before Android pauses this WebView: hand the plan over, then
          // arm tonight's job on it.
          if (night.native) {
            const plan = await handOver();
            await armOvernight(memoryRef.current, plan?.usable ?? 0, night.armed);
          }
          return;
        }
        if (!digestDue(new Date(), overnightNight())) return;
        if (busyRef.current || listeningRef.current) return;
        if (!configReady(cfg)) return;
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
        await learned(
          await runDigest(memoryRef.current, complete, new Date(), cfg.vertexServiceAccountJson),
        );
      } catch (err) {
        console.error("[Digest] failed:", err);
      } finally {
        running = false;
      }
    };
    void tick();
    const id = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [
    secretsReady,
    handOver,
    listMemory,
    busyRef,
    listeningRef,
    storedRef,
    memoryRef,
    syncMemoryRef,
  ]);

  // The nightly look at what failed (LessonsNight.kt): what it proposed is taken when JARVIS
  // is looked at, and the failures it reads are handed over when JARVIS is left.
  useEffect(() => {
    if (!inTauri()) return undefined;
    const swap = () => void exchangeLessons(document.visibilityState === "visible").catch(() => {});
    swap();
    document.addEventListener("visibilitychange", swap);
    return () => document.removeEventListener("visibilitychange", swap);
  }, []);

  const rememberFact = useCallback(
    async (text) => {
      const res = await memoryRef.current.remember(text, vertexSaJson);
      if (!res.ok) pushWarning(res.summary);
      await listMemory();
    },
    [listMemory, pushWarning, vertexSaJson, memoryRef],
  );
  const forgetMemory = useCallback(
    async (kind, id) => {
      let res = { ok: true };
      if (kind === "fact") res = await memoryRef.current.deleteFact(id);
      else if (kind === "playbook") {
        const hit = listPlaybooks().find((p) => p.workflowId === id);
        if (hit) res = removePlaybook(hit.name);
      } else if (kind === "phrasing") {
        forgetPhrasing(id);
      } else if (kind === "contactChoice") {
        forgetContactChoice(id);
      } else if (kind === "approval") {
        forgetApproval(id);
      } else if (kind === "lesson") {
        if (!forgetLesson(id)) res = { ok: false, summary: "That lesson couldn't be removed." };
      } else if (kind === "conversation") {
        const turns = await memoryRef.current.loadRecent(id);
        await memoryRef.current.deleteRecent(id);
        await removeChatActivity(turns || []);
        void refreshConversations();
      }
      if (!res.ok) pushWarning(res.summary);
      await listMemory();
    },
    [listMemory, pushWarning, removeChatActivity, memoryRef, refreshConversations],
  );

  return { memory, listMemory, rememberFact, forgetMemory };
}
