/* The HUD's own state: JARVIS driving it (uiCommand), today's agenda, the terminal's
 * command log and the screen look (Customize) — and `onDispatched`, what must happen
 * after any action, whoever dispatched it. */

import { useCallback, useEffect, useState } from "react";
import { getTodaySchedule, onScheduleChange } from "../../brain/schedule/store";
import {
  applyScreenAction,
  loadScreenConfig,
  patchScreenConfig,
} from "../../brain/mobile/screenConfig";
import { loadCommands, saveCommands } from "./storage";
import { uid } from "./shared";

export function useHud({ syncMemoryRef, sendManualLocation }) {
  // JARVIS driving its own HUD (control_interface tool). App.jsx watches uiCommand.nonce.
  const [uiCommand, setUiCommand] = useState(null);
  const emitUiCommand = useCallback((cmd) => {
    if (cmd) setUiCommand({ cmd, nonce: uid() });
  }, []);
  const [schedule, setSchedule] = useState(() => getTodaySchedule());
  const [commands, setCommands] = useState(() => loadCommands());
  const [screen, setScreen] = useState(() => loadScreenConfig());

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
  // One memory with the PC: `syncMemoryRef` is set by useMemorySync.
  const onDispatched = useCallback(
    (spec, result) => {
      logCommand(spec, result);
      if (spec?.type === "set_location" && result?.ok) {
        sendManualLocation(spec.do === "clear" ? { clear: true } : { place: spec.place });
      }
      // Re-read rather than trust result.data: a reset returns no config, and the
      // HUD kept the old look until the next launch.
      if (spec?.type === "screen" && result?.ok) setScreen(loadScreenConfig());
      if (result?.ok && ["remember", "forget", "routine"].includes(spec?.type)) {
        setTimeout(() => void syncMemoryRef.current?.(), 1500); // one memory with the PC
      }
    },
    [logCommand, syncMemoryRef, sendManualLocation],
  );

  const sendScreen = useCallback((patch) => {
    // Customize's Reset sends the voice tool's verb; merging it stored a dead
    // `reset` key and nothing changed.
    if (patch?.reset) {
      applyScreenAction({ do: "reset" });
      setScreen(loadScreenConfig());
      return;
    }
    setScreen(patchScreenConfig(patch || {}));
  }, []);

  return {
    uiCommand,
    emitUiCommand,
    schedule,
    commands,
    clearCommands,
    onDispatched,
    screen,
    sendScreen,
  };
}
