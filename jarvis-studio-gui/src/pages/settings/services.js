/* services.js — the services JARVIS thinks with, and what is resting: words and small sums for
   Models.jsx and the line about it in Settings. */
import { useEffect, useState } from "react";
import * as quota from "../../brain/quota";
import { clockAt } from "../dates";

/** Every key there is a place for. `field` is its name in the config, `has` in sysInfo; `use`
 *  says what it is for; `check`: the service can be asked whether a key works. */
export const SERVICES = [
  {
    id: "groq",
    name: "Groq",
    use: "I hear you with it, and think with it.",
    also: "Also how I hear you.",
    paste: "gsk_…",
    check: true,
    many: true,
    free: true,
    thinks: true,
    url: "https://console.groq.com/keys",
  },
  {
    id: "gemini",
    name: "Gemini",
    use: "I think with it, search the web and make pictures with it.",
    also: "Also how I search the web.",
    paste: "AIza… or AQ.…",
    check: true,
    many: true,
    free: true,
    thinks: true,
    url: "https://aistudio.google.com/apikey",
  },
  {
    id: "vertex",
    name: "Vertex AI",
    use: "Gemini on your Google Cloud credits. I hear you with it too if there’s no Groq key.",
    also: "On your Google Cloud credits.",
    field: "vertex_sa_json",
    has: "has_vertex_sa",
    paste: "Paste the whole JSON file",
    check: true,
    thinks: true,
    url: "https://console.cloud.google.com/iam-admin/serviceaccounts",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    use: "More free models. I turn to them when Groq and Gemini are busy.",
    also: "For when the others are busy.",
    paste: "sk-or-…",
    many: true,
    free: true,
    thinks: true,
    warn: "During a task on your phone, what’s on the screen goes to whichever model answers. That can be one of these.",
    url: "https://openrouter.ai/keys",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    use: "More free models. I turn to them when Groq and Gemini are busy.",
    also: "For when the others are busy.",
    paste: "nvapi-…",
    many: true,
    free: true,
    thinks: true,
    warn: "During a task on your phone, what’s on the screen goes to whichever model answers. That can be one of these.",
    url: "https://build.nvidia.com",
  },
  {
    id: "mistral",
    name: "Mistral",
    use: "More free models. I turn to them when Groq and Gemini are busy.",
    also: "For when the others are busy.",
    paste: "Your Mistral key",
    many: true,
    free: true,
    thinks: true,
    warn: "Mistral trains on what its free tier is sent. During a task on your phone that can be what’s on the screen.",
    url: "https://console.mistral.ai",
  },
  {
    id: "tavily",
    name: "Tavily",
    use: "I search the web with it when Gemini can’t: no key, or every key is resting.",
    also: "Web search when Gemini can’t.",
    paste: "tvly-…",
    many: true,
    url: "https://app.tavily.com",
  },
  {
    id: "keenable",
    name: "Keenable",
    use: "I search the web with it when Gemini can’t, and after Tavily if you have that too.",
    also: "Web search when Gemini can’t.",
    paste: "Your Keenable key",
    many: true,
    warn: "Keenable logs searches under its default data policy. Only an Enterprise agreement changes that.",
  },
].map((s) => ({ field: `${s.id}_api_key`, has: `has_${s.id}_key`, ...s }));

export const service = (id) => SERVICES.find((s) => s.id === id);
export const nameOf = (id) => service(id)?.name ?? (id === "offline" ? "Offline" : id);
/** A model of one service: ids like "gemini-…" are not unique across them. */
export const both = (provider, model) => `${provider}::${model}`;

/** When a rest of `seconds` ends, for a sentence: "until 19:05", "until tomorrow at 8:00". */
export function until(seconds, now) {
  const at = now + seconds * 1000;
  const days = Math.round(
    (new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5,
  );
  return days < 1
    ? `until ${clockAt(at)}`
    : days === 1
      ? `until tomorrow at ${clockAt(at)}`
      : `for ${days} days`;
}

/** The routes that rest after a rate limit, as models: one with several keys can still answer
 *  while one of them rests. `[{provider, model, keys, until}]`, soonest back first. */
export function restingModels({ benched = [] }, now) {
  const all = new Map();
  for (const { route, secondsLeft } of benched) {
    const [provider, model] = route.split("\u001f");
    const had = all.get(both(provider, model));
    all.set(both(provider, model), {
      provider,
      model,
      keys: (had?.keys ?? 0) + 1,
      left: Math.min(had?.left ?? Infinity, secondsLeft),
    });
  }
  return [...all.values()]
    .sort((a, b) => a.left - b.left)
    .map(({ left, ...m }) => ({ ...m, until: until(left, now) }));
}

/** What each model's service last said is left of its tightest limit, over all its keys:
 *  both(provider, model) → a number. Only Groq says so. */
export function leftNow({ remaining = {} }) {
  const all = {};
  for (const [route, n] of Object.entries(remaining)) {
    const [provider, model] = route.split("\u001f");
    all[both(provider, model)] = Math.max(n, all[both(provider, model)] ?? 0);
  }
  return all;
}

const readResting = () => restingModels(quota.snapshot(), Date.now());
const readLeft = () => leftNow(quota.snapshot());
export const useResting = () => usePolled(readResting);
export const useLeft = () => usePolled(readLeft);

/** Read again every few seconds: a rest ends by itself. */
function usePolled(read) {
  const [now, setNow] = useState(read);
  useEffect(() => {
    const t = setInterval(
      () =>
        setNow((had) => {
          const next = read();
          return JSON.stringify(next) === JSON.stringify(had) ? had : next;
        }),
      5000,
    );
    return () => clearInterval(t);
  }, [read]);
  return now;
}

/** "Groq and Gemini, 1 model resting until 19:05". */
export function keysLine(sysInfo, resting) {
  const names = SERVICES.filter((s) => sysInfo[s.has]).map((s) => s.name);
  if (!names.length) return "No key yet, so I can’t think";
  const have = names.length < 3 ? names.join(" and ") : `${names.length} services`;
  if (!resting.length) return have;
  return resting.length === 1
    ? `${have}, 1 model resting ${resting[0].until}`
    : `${have}, ${resting.length} models resting`;
}
