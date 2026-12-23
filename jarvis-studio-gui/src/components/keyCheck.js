/* keyCheck.js — checking a pasted key with the service it is for, before it is used: setup
   (MobileOnboarding.jsx) does it as it is typed, Settings when it is saved. */
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { checkKey } from "../brain/providers/models";
import { splitKeys } from "../brain/resolveConfig";
import { inTauri } from "../brain/tools/httpClient";

/** The services that can be asked, and where their keys come from. */
export const PROVIDERS = {
  groq: { name: "Groq", url: "https://console.groq.com/keys", host: "console.groq.com" },
  gemini: {
    name: "Google AI Studio",
    url: "https://aistudio.google.com/apikey",
    host: "aistudio.google.com",
  },
  vertex: {
    name: "Google Cloud",
    url: "https://console.cloud.google.com/iam-admin/serviceaccounts",
    host: "console.cloud.google.com",
  },
};

// The phone's browser, not JARVIS's own WebView (same command as the update notice).
export function openExternal(e, url) {
  if (!inTauri()) return; // browser preview: the link's own target=_blank opens it
  e.preventDefault();
  void invoke("plugin:phone|open_url", { url }).catch(() => {});
}

/** The keys in what was pasted: a service account is one, the others go one per line. */
export const keysIn = (provider, raw) =>
  provider === "vertex" ? [raw.trim()].filter(Boolean) : splitKeys(raw);

function verdict(states) {
  const total = states.length;
  const count = (s) => states.filter((x) => x === s).length;
  const bad = count("rejected");
  const state =
    bad === total ? "rejected" : bad ? "partial" : count("ok") === total ? "ok" : "unverified";
  return { state, total, bad };
}

/** Asks once: {state: "ok" | "unverified" | "partial" | "rejected", total, bad}. */
export const checkKeys = async (provider, keys) =>
  verdict(await Promise.all(keys.map((k) => checkKey(provider, k))));

/** Live verdict for one field: also "empty" and "checking". */
export function useKeyCheck(provider, raw) {
  const keys = useMemo(() => keysIn(provider, raw), [provider, raw]);
  const [done, setDone] = useState({ raw: null });
  useEffect(() => {
    if (!keys.length) return undefined;
    let live = true;
    // Wait for typing/pasting to settle so each keystroke isn't a network call.
    const t = setTimeout(() => {
      void checkKeys(provider, keys).then((found) => live && setDone({ raw, found }));
    }, 600);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [provider, raw, keys]);

  const total = keys.length;
  if (!total) return { state: "empty", total };
  if (done.raw !== raw) return { state: "checking", total };
  return done.found;
}

/** What to say under a field whose key was refused, or couldn't be checked. */
export function fieldNote(provider, { state, total }) {
  const p = PROVIDERS[provider];
  if (state === "rejected" || state === "partial") {
    if (provider === "vertex") {
      return "Google Cloud didn't accept this. Use the service account's JSON key file exactly as downloaded.";
    }
    return `${p.name} didn't accept ${total > 1 ? "one of these keys" : "this key"}. Copy it again from ${p.host}.`;
  }
  if (state === "unverified") {
    return `Couldn't reach ${p.name} to check. It will be tried when you start.`;
  }
  return "";
}
