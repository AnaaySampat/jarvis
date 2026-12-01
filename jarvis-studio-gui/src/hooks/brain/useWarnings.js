/* The HUD's warning toasts: every domain hook pushes through `pushWarning`. */

import { useCallback, useState } from "react";
import { uid } from "./shared";

export function useWarnings() {
  const [warnings, setWarnings] = useState([]);

  /** `action` ({ label, run }) adds a button beside the text — e.g. "Get it". */
  const pushWarning = useCallback((text, action) => {
    setWarnings((prev) => [...prev, { text, action, id: uid() }]);
  }, []);

  const dismissWarning = useCallback(
    (id) => setWarnings((prev) => prev.filter((w) => w.id !== id)),
    [],
  );

  return { warnings, pushWarning, dismissWarning };
}
