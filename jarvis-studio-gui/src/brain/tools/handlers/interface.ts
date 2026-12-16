/**
 * Handlers for JARVIS's own settings and surface: pinning the user's location, driving
 * its own HUD panels (`ui`), and HUD screen customisation.
 */

import type { ToolResult } from "../../types";
import { applyScreenAction } from "../../mobile/screenConfig";
import type { LocationService } from "../location";
import { type DispatchDeps, type Handler, notReady } from "./shared";

// ── Location pin (drives weather / places / "near me" search) ──
export const setLocationTool: Handler = (spec, deps) =>
  setLocation(deps.location, String(spec.do ?? "set"), String(spec.place ?? ""));

export const ui: Handler = (spec, deps) => controlInterface(deps, String(spec.do ?? ""));

// ── HUD screen customisation (local config) ──
export const screen: Handler = (spec) => {
  const text = (key: string) => (typeof spec[key] === "string" ? spec[key] : undefined);
  const r = applyScreenAction({
    do: text("do"),
    colour: text("colour"),
    hex: text("hex"),
    style: text("style"),
    preset: text("preset"),
    background: text("background"),
    density: text("density"),
    panel: text("panel"),
    direction: text("direction"),
  });
  return { ok: r.ok, summary: r.summary, data: r.config };
};

/**
 * JARVIS controlling its OWN interface. Unlike phone_task (which drives OTHER apps
 * through the accessibility service — and can barely see JARVIS's own canvas HUD),
 * this speaks directly to the React layer: `deps.onUiCommand` hands the action to
 * App.jsx's uiCommand effect, which owns every panel/toggle. No a11y, no screenshots.
 */
function controlInterface(deps: DispatchDeps, action: string): ToolResult {
  const cmd = action.trim().toLowerCase();
  if (!cmd) return { ok: false, summary: "Which part of the interface, sir?" };
  if (!deps.onUiCommand) {
    return notReady("I can't reach my own interface controls right now, sir.");
  }
  deps.onUiCommand(cmd);
  return { ok: true, summary: UI_CONFIRM[cmd] ?? "Done, sir." };
}

/** Truthful spoken confirmation per self-control action. */
const UI_CONFIRM: Record<string, string> = {
  open_chat: "Opened the conversation log, sir.",
  close_chat: "Closed the conversation log.",
  open_settings: "Opened Settings, sir.",
  close_settings: "Closed Settings.",
  open_activity: "Opened Agent Activity, sir.",
  close_activity: "Closed Agent Activity.",
  open_customize: "Opened the home-screen customiser, sir.",
  close_customize: "Closed the customiser.",
  open_remote: "Opened the Remote PC & TV screen, sir.",
  close_remote: "Closed the Remote PC & TV screen.",
  listen: "Listening, sir.",
  stop_speaking: "Stopped.",
  mute: "Muted — I'll show replies as text, sir.",
  unmute: "Unmuted, sir.",
  conversation_mode_on: "Conversation mode on — I'll keep it brief, sir.",
  conversation_mode_off: "Conversation mode off, sir.",
  new_conversation: "Started a fresh conversation, sir.",
  clear_chat: "Cleared the conversation, sir.",
  expand_all: "Expanded every panel, sir.",
  collapse_all: "Minimised every panel, sir.",
};

/** Pin or clear the user's location (the `set_my_location` tool). */
async function setLocation(
  location: LocationService,
  action: string,
  place: string,
): Promise<ToolResult> {
  if (action === "clear") {
    location.clearPinned();
    return { ok: true, summary: "Cleared your pinned location — I'll auto-detect it again, sir." };
  }
  const p = place.trim();
  if (!p) return { ok: false, summary: "Which place should I pin, sir?" };
  location.setPinned(p);
  // Confirm the PIN resolves so we don't silently pin an un-geocodable name. A fix from
  // GPS or the IP (the resolver's fallbacks) is not that place: no pin, and say so.
  const coords = await location.coords();
  if (coords?.source !== "pin") {
    location.clearPinned();
    return { ok: false, summary: `I couldn't find “${p}” on the map, sir, so I haven't pinned it.` };
  }
  return { ok: true, summary: `Pinned your location to ${coords.place || p}, sir.` };
}
