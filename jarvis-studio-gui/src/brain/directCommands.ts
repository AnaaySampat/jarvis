/**
 * Complete one-step commands JARVIS runs without asking a model: switches, alarms,
 * timers, volume, "call X", "open X" (for apps on practically every phone).
 *
 * The logic is Rust: `core/src/language/direct_commands.rs`. This module is its typed face.
 */

import { coreCall } from "./core";
import type { ToolCall } from "./types";

/**
 * Anchored whole-command grammar. Ambiguous, relative and compound requests use the model.
 * `tv`: a TV is paired, so media words are left to the model (they may mean the TV).
 */
export function directCommand(
  text: string,
  { tv = false }: { tv?: boolean } = {},
): ToolCall | undefined {
  return coreCall<ToolCall | null>("language.direct_command", text, tv) ?? undefined;
}
