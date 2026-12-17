/* ── Answering with JARVIS closed (BackgroundTurn.kt, MASTERPLAN idea 1) ────────
 * Keeps the phone's copy of the settings it decides with while the WebView is paused
 * (Settings ▸ "Answer with JARVIS closed", off by default; the WhatsApp mode; whether
 * the PC is online), and when JARVIS is back on screen brings in what the phone
 * answered by itself: the turn in the chat, a reminder's agenda row, a routine's run.
 * Polled (§5), never the event bridge. */

import { useEffect, useRef } from "react";
import { backgroundConfig, takeBackgroundTurns } from "../../brain/platform";
import { applyBackgroundTurns } from "../../brain/background";
import { syncPlanRuns } from "../../brain/schedule/routines";
import { runSchedule } from "../../brain/schedule/store";
import { inTauri } from "../../brain/tools/httpClient";
import { WA_MODES } from "./storage";
import { PC_COMMAND_WAIT_MS } from "./shared";

// How often JS looks while it's on screen (the phone only answers while it's paused).
const TAKE_MS = 10_000;

export function useBackgroundTurns({ stored, pcState, busyRef, beginChat }) {
  const answerClosed = stored.bgAnswer === true;
  const waMode = WA_MODES.has(stored.waMode) ? stored.waMode : "off";
  const pcOnline = pcState === "online";
  useEffect(() => {
    if (!inTauri()) return;
    void backgroundConfig(answerClosed, waMode, pcOnline);
  }, [answerClosed, waMode, pcOnline]);

  const beginRef = useRef(beginChat);
  useEffect(() => {
    beginRef.current = beginChat;
  }, [beginChat]);
  useEffect(() => {
    if (!inTauri()) return undefined;
    let running = false;
    const take = async () => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        const turns = await takeBackgroundTurns();
        if (!turns.length) return;
        await applyBackgroundTurns(turns, {
          show: async (display, request, reply) => {
            // Let a turn in flight finish first, so the two don't interleave.
            const until = Date.now() + PC_COMMAND_WAIT_MS;
            while (busyRef.current && Date.now() < until) {
              await new Promise((r) => setTimeout(r, 250));
            }
            const chat = await beginRef.current(request, display, undefined, true);
            await chat.finish(reply);
          },
          addAgenda: (day, time, task) => runSchedule({ do: "add", day, time, task }).ok,
          markRoutine: async (name, date) => {
            await syncPlanRuns(async () => [{ name, date, ok: true, summary: "", at: 0 }]);
          },
        });
      } finally {
        running = false;
      }
    };
    void take();
    document.addEventListener("visibilitychange", take);
    const id = setInterval(() => void take(), TAKE_MS);
    return () => {
      document.removeEventListener("visibilitychange", take);
      clearInterval(id);
    };
  }, [busyRef]);
}
