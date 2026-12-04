/**
 * How an action is classified, and its identity. The classifications (`hasSideEffect`,
 * `informationOnly`, `setsAbsoluteState`, `repeatsUncertain`, `blocksProgress`,
 * `repeatableStep`) are decisions and live in Rust (`core/src/tools/operations.rs`), keyed by
 * the spec type a tool lowers to. `canonical` and `operationKey` stay here: the
 * key is persisted in workflow journals on phones and depends on ICU `localeCompare`
 * key ordering, NFC normalisation and JS number formatting, so it must be computed by
 * the engine that wrote the stored ones.
 */
import type { ActionSpec } from "../types";
import { coreCall } from "../core";

/** Unknown action types are conservatively treated as effects. Reads may repeat. */
export function hasSideEffect(spec: ActionSpec): boolean {
  return coreCall("tools.has_side_effect", String(spec.type), String(spec.do), spec.do == null);
}

/** May an information-only turn (a consultation) run this? Reads of the web, the clock and
 *  the user's own stores only: stricter than `!hasSideEffect`. */
export function informationOnly(spec: ActionSpec): boolean {
  return coreCall("tools.information_only", String(spec.type), String(spec.do), spec.do == null);
}

/** Re-applying an absolute state after a later mutation is a new operation. */
export function setsAbsoluteState(spec: ActionSpec): boolean {
  return coreCall("tools.sets_absolute_state", String(spec.type), String(spec.do));
}

/** Could `next` repeat one of the effects this request ran whose outcome is unknown? `null`
 *  stands for one this request can't describe (it came from a resumed run). */
export function repeatsUncertain(uncertain: (ActionSpec | null)[], next: ActionSpec): boolean {
  return coreCall("tools.repeats_uncertain", uncertain, next);
}

/** Does an unconfirmed effect leave the rest of the request unknowable (a phone or PC task,
 *  or one this request can't describe)? Only then does the round budget stop growing. */
export function blocksProgress(uncertain: (ActionSpec | null)[]): boolean {
  return coreCall("tools.blocks_progress", uncertain);
}

/** A relative step ("volume up", "next track") whose repeat is another step once the
 *  earlier one worked. */
export function repeatableStep(spec: ActionSpec): boolean {
  return coreCall("tools.repeatable_step", String(spec.type), String(spec.do));
}

export function canonical(value: unknown): unknown {
  if (typeof value === "string") return value.normalize("NFC").trim();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}

/** Hash the lowered action, not provider IDs or raw arguments. No message bodies in storage. */
export async function operationKey(spec: ActionSpec): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(spec)));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
