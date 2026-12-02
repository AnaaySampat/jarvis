/**
 * Small, original task-specific guidance packs for JARVIS.
 *
 * These are operating notes, not vendor system prompts or model/provider integrations.
 * They are appended to the existing JARVIS contract; they never replace tool policy,
 * action permissions, provider routing, or result verification.
 *
 * The packs and the choice between them are Rust: `core/src/language/task_guidance.rs`.
 * This module is its typed face.
 */

import { coreCall } from "./core";

export type TaskGuidanceKind =
  "coding" | "research" | "writing" | "automation" | "voice" | "planning" | "security" | "general";

/** English task cues, ordered from specific intents to broad requests. */
export function taskGuidanceKind(text: string): TaskGuidanceKind {
  return coreCall("language.task_guidance_kind", text);
}

/** The guidance pack for a request, ready to append to the system prompt. */
export function taskGuidanceFor(text: string): string {
  return coreCall("language.task_guidance_for", text);
}
