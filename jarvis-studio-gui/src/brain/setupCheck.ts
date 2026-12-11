/**
 * "Check my setup" (after OpenClaw's `doctor`): one tap reads what JARVIS can know about
 * its own setup and lists, for each thing that needs the user, the one fix. The findings
 * are the core's (`core/src/setup.rs`); this module only gathers the facts, and the UI
 * (components/SetupCheck.jsx) runs the fix through the buttons Settings already has.
 */

import { coreCall } from "./core";
import { homeNetwork, readEcosystemHealth, type HomeNetwork, type NativeHealth } from "./platform";
import { listRoutines, type Routine } from "./schedule/routines";
import { listIntents, type StandingIntent } from "./schedule/intents";

export interface SetupItem {
  id: string;
  status: "fix" | "unknown" | "ok";
  title: string;
  detail: string;
  fix?: { action: string; label: string };
}

export interface SetupReport {
  items: SetupItem[];
  fixes: number;
  summary: string;
}

/** What the app already knows (useBrain's sysInfo, the PC link). */
export interface SetupInputs {
  sysInfo: Record<string, unknown>;
  /** usePcLink's state when a PC is paired; "" when none is. */
  pcState: string;
  online: boolean;
}

/** The facts the core checks, from the native health report and the stores. */
export function setupFacts(
  inputs: SetupInputs,
  native: NativeHealth | null,
  home: HomeNetwork | null,
  routines: Routine[],
  intents: StandingIntent[],
) {
  const { sysInfo } = inputs;
  const perm = (name: string): boolean | null => {
    const v = native?.ok ? native.permissions?.[name] : undefined;
    return typeof v === "boolean" ? v : null;
  };
  const armed = intents.filter((i) => i.state === "armed");
  return {
    native: native?.ok === true,
    online: inputs.online,
    keys: sysInfo.needs_setup === false,
    accessibility: perm("accessibility"),
    microphone: perm("microphone"),
    calendar: perm("calendar"),
    notificationAccess: perm("notificationAccess"),
    notifications: perm("notifications"),
    batteryExempt: native?.ok ? native.batteryExempt : null,
    backgroundRestricted: native?.ok ? native.backgroundRestricted : null,
    wakeWord: sysInfo.wake_word !== false,
    whatsapp: typeof sysInfo.wa_mode === "string" && sysInfo.wa_mode !== "off",
    calendarSync: sysInfo.calendar_sync === true,
    telegram: sysInfo.telegram_on === true,
    telegramState: typeof sysInfo.telegram_state === "string" ? sysInfo.telegram_state : "",
    pcState: inputs.pcState,
    homeWaiting:
      routines.filter((r) => r.trigger === "home" && r.origin !== "pc").length +
      armed.filter((i) => i.on === "home").length,
    homes: home?.homes ?? 0,
    messageWaiting: armed.filter((i) => i.on === "message").length,
    notifying:
      routines.filter((r) => (r.time || r.trigger === "home") && r.origin !== "pc").length +
      armed.filter((i) => i.on === "home" || i.on === "message").length,
  };
}

/** Run the check. Reads the phone's health and home Wi-Fi afresh each time. */
export async function checkSetup(inputs: SetupInputs): Promise<SetupReport> {
  const [native, home] = await Promise.all([readEcosystemHealth(), homeNetwork("status")]);
  return coreCall("setup.check", setupFacts(inputs, native, home, listRoutines(), listIntents()));
}
