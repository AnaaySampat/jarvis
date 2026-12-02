import { useEffect, useRef } from "react";
import { onBackButtonPress } from "@tauri-apps/api/app";

/** The handlers of the panels open now, the most recently opened last. */
const stack = [];
let listener = null;
let registering = false;

/** One native listener while any panel is open, none otherwise. */
function sync() {
  if (stack.length && !listener && !registering) {
    registering = true;
    onBackButtonPress(() => stack[stack.length - 1]?.current())
      .then((l) => {
        registering = false;
        if (stack.length) listener = l;
        else void l.unregister();
      })
      .catch(() => {
        registering = false; // no listener = Android's default back, same as before
      });
  } else if (!stack.length && listener) {
    void listener.unregister();
    listener = null;
  }
}

/**
 * Route the Android back button to `handler` while `active`. Only the most recently
 * opened panel gets it: each panel used to register a listener of its own, and Tauri
 * calls every one, so Back on a sheet opened over the chat closed the chat too.
 *
 * Tauri's AppPlugin only diverts back to JS while a listener is registered, so the
 * listener lives exactly as long as some panel is active — with none, back falls
 * through to Android and leaves the app, as it always has.
 * This is the Channel bridge CLAUDE.md rule 4 warns about, but its drops were
 * during WebView startup reloads; panels only open well after that (live-verified
 * 2026-09-25, docs/ARCHITECTURE.md).
 */
export function useAndroidBack(active, handler) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!active || !("__TAURI_INTERNALS__" in window)) return;
    stack.push(ref);
    sync();
    return () => {
      stack.splice(stack.lastIndexOf(ref), 1);
      sync();
    };
  }, [active]);
}
