/* useSharedPdf.js — a PDF shared to JARVIS from another app (ShareInbox.kt), handed over once.
   Polled like every native signal (ARCHITECTURE §5), when JARVIS comes forward, which a share
   makes it do, and every few seconds while it is in front. */
import { useEffect, useRef } from "react";
import { pollShareFile, takeShareFile } from "../brain/platform";
import { makeKV } from "../brain/memory/store";

const KEY = "jarvis.android.sharedFile.v1";
const WHY_NOT = {
  too_big: "That PDF is over 10 MB, which is more than I can open.",
  not_pdf: "What you shared isn’t a PDF I can open.",
  unreadable: "The other app didn’t let me read that PDF. Save it first, then share it.",
};

function toFile({ name, data }) {
  const raw = atob(data);
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  return new File([bytes], name || "Shared.pdf", { type: "application/pdf" });
}

/** `onFile(file)`, or `onProblem(words)`. */
export function useSharedPdf({ enabled, onFile, onProblem }) {
  const to = useRef({ onFile, onProblem });
  useEffect(() => {
    to.current = { onFile, onProblem };
  }, [onFile, onProblem]);
  useEffect(() => {
    if (!enabled) return undefined;
    const kv = makeKV();
    let busy = false;
    const tick = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const s = await pollShareFile();
        const key = s?.seq ? `${s.boot}:${s.seq}` : "";
        if (!key || kv.get(KEY) === key) return;
        kv.set(KEY, key);
        const got = s.error ? null : await takeShareFile(s.seq);
        if (got) to.current.onFile(toFile(got));
        else to.current.onProblem(WHY_NOT[s.error] ?? WHY_NOT.unreadable);
      } catch {
        /* the next look tries again */
      } finally {
        busy = false;
      }
    };
    void tick();
    const id = setInterval(tick, 3_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [enabled]);
}
