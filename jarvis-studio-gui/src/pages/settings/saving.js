/* saving.js — a setting is saved the moment it is changed; these keep that honest. */
import { useCallback, useEffect, useRef, useState } from "react";

const LOST = "That didn’t save. Try it again.";

/** `[save, problem]`: writes a part of the config at once (`sendConfig` answers false when
 *  something of it was refused) and keeps the sentence to show when it didn't. */
export function useSave(onSave) {
  const [problem, setProblem] = useState("");
  const save = useCallback(
    async (cfg) => {
      setProblem("");
      try {
        if ((await onSave(cfg)) !== false) return true;
        setProblem(LOST);
      } catch (error) {
        setProblem(error?.message || LOST);
      }
      return false;
    },
    [onSave],
  );
  return [save, problem];
}

/** A value that is dragged: shown at once, saved when it has rested. Screen readers change a
 *  slider without ever lifting a finger, so the last move is what counts, not the release. */
export function useSettled(value, save, ms = 400) {
  const [draft, setDraft] = useState(null);
  const due = useRef(null);
  const write = useRef(save);
  useEffect(() => {
    write.current = save;
  });
  const flush = useCallback(() => {
    if (!due.current) return;
    clearTimeout(due.current.timer);
    const { next } = due.current;
    due.current = null;
    void Promise.resolve(write.current(next)).then(() => due.current || setDraft(null));
  }, []);
  useEffect(() => flush, [flush]);
  const set = (next) => {
    setDraft(next);
    clearTimeout(due.current?.timer);
    due.current = { next, timer: setTimeout(flush, ms) };
  };
  return [draft ?? value, set];
}
