/**
 * The short line JARVIS says the moment a long task starts on a spoken request ("On it:
 * open Spotify and play lofi."), so a request that takes a minute isn't met with silence.
 * Built from the task's own typed goal in Rust (`core/src/tools/announce.rs`).
 */

import { coreCall } from "./core";
import { usualPhoneTime } from "./proof";

/** The line for an `onAgentEvent` event that starts a phone, TV or PC task, else null. */
export function taskStartLine(ev: {
  event: string;
  data?: Record<string, unknown>;
}): string | null {
  // Only these can start one; the rest (screenshots among them) never cross to the core.
  if (ev.event !== "agent_task" && ev.event !== "agent_message") return null;
  const usual =
    ev.data?.kind === "phone" && typeof ev.data.goal === "string"
      ? usualPhoneTime(ev.data.goal)
      : null;
  return coreCall<string | null>("tools.task_start_line", ev, usual);
}
