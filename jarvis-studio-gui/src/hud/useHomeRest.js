/* The home opens on the conversation while it's fresh, and on the greeting once it isn't:
   after half an hour away the last chat steps back behind one line ("Back to …"). It isn't
   closed: the next request still goes into it, and then it all shows again. An answer that
   came while JARVIS was closed is new, so that one always shows. */
import { useCallback, useEffect, useMemo, useState } from "react";

export const REST_MS = 30 * 60_000;
const KEY = "jarvis.android.home-seen.v1";

/** Where a chat has got to: its newest request, and whether that was answered. By the ids
 *  the store keeps, because it shortens long answers and keeps only the newest messages. */
export const threadMark = (thread) => {
  const last = thread[thread.length - 1];
  if (!last) return "";
  const done = Boolean(last.a?.text?.trim()) && !last.a.streaming;
  return `${last.q.id ?? last.q.text?.slice(0, 40) ?? ""}.${done ? "answered" : "open"}`;
};

export function readSeen(storage = globalThis.localStorage) {
  try {
    return JSON.parse(storage.getItem(KEY)) || null;
  } catch {
    return null;
  }
}
function writeSeen(seen, storage = globalThis.localStorage) {
  try {
    storage.setItem(KEY, JSON.stringify(seen));
  } catch {
    /* storage full or missing: the chat simply shows */
  }
}

/** Whether this chat is one the user last looked at more than half an hour ago. */
export const isOld = (mark, seen, now) =>
  Boolean(mark) && seen?.mark === mark && now - seen.at > REST_MS;

/** `enabled` false (the desktop shares HudApp): nothing rests and nothing is kept. */
export function useHomeRest(thread, status, enabled = true) {
  const mark = threadMark(thread);
  // When JARVIS last came to the front: a chat is old or not as of then, not as you read it.
  const [front, setFront] = useState(Date.now);
  const old = useMemo(() => enabled && isOld(mark, readSeen(), front), [enabled, mark, front]);
  const resting = old && status === "idle";

  useEffect(() => {
    if (!enabled) return undefined;
    const saw = () => {
      if (mark && !resting) writeSeen({ mark, at: Date.now() });
    };
    // An answer that comes while JARVIS is away hasn't been seen.
    if (globalThis.document?.visibilityState !== "hidden") saw();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") saw();
      else setFront(Date.now());
    };
    globalThis.document?.addEventListener?.("visibilitychange", onVisibility);
    return () => globalThis.document?.removeEventListener?.("visibilitychange", onVisibility);
  }, [enabled, mark, resting]);

  const wake = useCallback(() => {
    writeSeen({ mark, at: Date.now() });
    setFront((at) => Math.max(at + 1, Date.now())); // always another value, so it is read again
  }, [mark]);
  return [resting, wake];
}
