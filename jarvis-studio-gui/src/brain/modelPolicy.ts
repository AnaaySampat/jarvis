/**
 * Human-friendly model strength labels plus the lightweight request classifier
 * used by Auto mode. These are deliberately conservative: a weak model only
 * receives greetings and other throwaway turns; anything useful remains smart.
 *
 * The logic is Rust: `core/src/policy.rs`. This module is its typed face.
 */

import { coreCall } from "./core";

export type ModelClass = "dumb" | "smart" | "very-smart" | "image";
export type ChatModelClass = Exclude<ModelClass, "image">;

/** Classify a model id without relying on provider-specific display names. */
export function modelClassFor(modelId: string): ModelClass {
  return coreCall("policy.model_class_for", modelId ?? "");
}

/** Pick an Auto strength for the user's actual request, not merely its length. */
export function taskModelClass(text: string): ChatModelClass {
  return coreCall("policy.task_model_class", text ?? "");
}

/** A second completion model is useful for synthesis or several requirements,
 * not for checking a single tool's receipt. Actual multi-tool turns also qualify
 * in the turn loop, even if their original wording looked simple. */
export function isComplexTask(text: string): boolean {
  return coreCall("policy.is_complex_task", text);
}

/**
 * True only for a request to CREATE or show a new image. Questions about image
 * technology, editing tutorials, or a description of an existing image remain
 * normal chat turns.
 */
export function isImageGenerationRequest(text: string): boolean {
  return coreCall("policy.is_image_generation_request", text ?? "");
}

/** A single local-weather lookup can use the tool's complete, readable answer.
 * Deliberately excludes other cities, advice, comparisons and combined actions. */
export function isDirectWeatherRequest(text: string): boolean {
  return coreCall("policy.is_direct_weather_request", text);
}

/** A plain request to read the local notification list needs the reader, not a
 * model deciding whether it has access. Filters/compound actions keep full routing. */
export function isDirectNotificationRequest(text: string): boolean {
  return coreCall("policy.is_direct_notification_request", text);
}
