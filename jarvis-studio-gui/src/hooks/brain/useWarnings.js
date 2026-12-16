/* The HUD's warning toasts: every domain hook pushes through `pushWarning`. */

import { useCallback, useEffect, useRef, useState } from "react";
import { coreLoadFailure } from "../../brain/core";

/** A warning with nothing to tap goes by itself after this long. */
export const WARNING_EXPIRE_MS = 8_000;
/** At most this many toasts on screen; the newest win. */
export const MAX_VISIBLE_WARNINGS = 3;

/** Ids that never repeat: dismissal and expiry go by id, and two warnings pushed in the
 *  same tick must not share one (a time-based id can). */
let seq = 0;
const uid = () => `w${++seq}`;

/** The startup warning when the Rust core didn't load (main.jsx renders anyway). */
function startupWarnings() {
  if (!coreLoadFailure()) return [];
  return [
    {
      text: "JARVIS core failed to load, so I can't answer requests. Reload to try again.",
      action: { label: "Reload", run: () => window.location.reload() },
      id: uid(),
      count: 1,
    },
  ];
}

export function useWarnings() {
  const [warnings, setWarnings] = useState(startupWarnings);
  const timers = useRef(new Set());

  const dismissWarning = useCallback(
    (id) => setWarnings((prev) => prev.filter((w) => w.id !== id)),
    [],
  );

  /** `action` ({ label, run }) adds a button beside the text — e.g. "Get it". The same
   *  text again doesn't stack: it moves to the newest place with a count ("×2"), under a
   *  new id so a watcher (AssistSheet) sees it arrive. */
  const pushWarning = useCallback(
    (text, action) => {
      const id = uid();
      setWarnings((prev) => {
        const same = prev.find((w) => w.text === text);
        const entry = {
          text,
          action,
          id,
          count: same ? (same.count ?? 1) + 1 : 1,
        };
        return [...prev.filter((w) => w !== same), entry];
      });
      // One with a button waits for it; the rest read and go.
      if (!action) {
        const timer = setTimeout(() => {
          timers.current.delete(timer);
          dismissWarning(id);
        }, WARNING_EXPIRE_MS);
        timers.current.add(timer);
      }
    },
    [dismissWarning],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending) clearTimeout(t);
      pending.clear();
    };
  }, []);

  return { warnings, pushWarning, dismissWarning };
}
