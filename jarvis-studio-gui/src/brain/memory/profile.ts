/**
 * "About you" and JARVIS's personality: two short texts the user writes in Settings ▸
 * About you, after OpenClaw's USER.md / SOUL.md. Kept with the keyword memory's store;
 * quoted into the system prompt (requests/systemPrompt.ts) as the user's own words, below
 * the prompt's rules. Cleaning and the prompt's wording are the core's
 * (`core/src/memory/profile.rs`); this module keeps the storage.
 */

import { coreCall } from "../core";
import { makeKV, readJson, writeJson } from "./store";

export interface Profile {
  about: string;
  personality: string;
}

export interface ProfileResult {
  ok: boolean;
  summary: string;
  profile: Profile;
}

const KEY = "jarvis.android.profile.v1";
const kv = makeKV();

/** UTF-16 units each text keeps (core `ABOUT_MAX`, `PERSONALITY_MAX`). */
export const ABOUT_MAX = 2000;
export const PERSONALITY_MAX = 1200;

/** Starting points for the personality, to edit or keep. */
export const PERSONALITY_PRESETS: readonly { name: string; text: string }[] = [
  {
    name: "Classic",
    text: "Calm, precise and discreet, with a dry, light wit when it fits. Call me sir now and then.",
  },
  {
    name: "Friendly",
    text: "Warm and casual, like a helpful friend. Use my first name, keep it relaxed, and skip the formality.",
  },
  {
    name: "Brief",
    text: "As short as possible. Answer first, no small talk, no pleasantries, no follow-up questions unless something is missing.",
  },
  {
    name: "Coach",
    text: "Encouraging and upbeat. Nudge me to follow through on what I said I'd do, and celebrate small wins.",
  },
];

export function loadProfile(): Profile {
  const raw = readJson<Partial<Profile> | null>(kv, KEY, null);
  return {
    about: typeof raw?.about === "string" ? raw.about : "",
    personality: typeof raw?.personality === "string" ? raw.personality : "",
  };
}

/** Save both texts, cleaned and capped; the answer says what happened. */
export function saveProfile(p: Profile): ProfileResult {
  const cleaned = coreCall<{ profile: Profile; cut: boolean; summary: string }>(
    "memory.profile_clean",
    { about: p.about ?? "", personality: p.personality ?? "" },
  );
  if (!writeJson(kv, KEY, cleaned.profile)) {
    return { ok: false, summary: "Couldn't save it: the phone's storage refused.", profile: p };
  }
  return { ok: true, summary: cleaned.summary, profile: cleaned.profile };
}

/** The system prompt's profile sections; "" when there's nothing to say. A turn run for
 *  someone else (`isolated`) gets the personality only. */
export function profilePrompt(isolated: boolean): string {
  const p = loadProfile();
  if (!p.about.trim() && !p.personality.trim()) return "";
  return coreCall("memory.profile_prompt", p, isolated);
}
