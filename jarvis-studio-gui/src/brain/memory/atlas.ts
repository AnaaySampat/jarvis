/**
 * App Atlas (MASTERPLAN §2): phone skills learned from the tasks JARVIS finishes.
 *
 * A finished phone task whose trace compiles becomes a skill that can answer the next
 * request in the same shape without the model, ending on a step JARVIS asks about first
 * (Send: an F4 decision, unlock required, private on the lock screen). A skill that no
 * longer matches the screen is repaired as a new revision, and every revision earns
 * trust again. Off by default: until the user turns it on, no replay asks about Send
 * (the run stops before it) and nothing is repaired.
 */

import { makeKV } from "./store";

const KEY = "jarvis.appAtlas.enabled";
const kv = makeKV();

/** The App Atlas switch: off until the user turns it on. */
export function atlasEnabled(): boolean {
  try {
    return kv.get(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAtlasEnabled(on: boolean): void {
  try {
    if (on) kv.set(KEY, "1");
    else kv.remove(KEY);
  } catch {
    // Storage unavailable: the switch stays off.
  }
}
