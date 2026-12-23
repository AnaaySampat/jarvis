/* The home opens on the conversation while it's fresh, and on the greeting once it isn't:
   after half an hour away the last chat steps back behind one line ("Back to …"). It isn't
   closed: the next request still goes into it, and then it all shows again. An answer that
   came while JARVIS was closed is new, so that one always shows. */
import { useCallback, useEffect, useMemo, useState } from "react";

export const REST_MS = 30 * 60_000;
const KEY = "jarvis.android.home-seen.v1";

/** A chat's fingerprint: enough to tell that something was added, without its words. */
export const threadMark = (thread) => {
  const last = thread[thread.length - 1];
  return last ? `${thread.length}.${last.q.text?.length ?? 0}.${last.a?.text?.length ?? 0}` : "";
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

export function useHomeRest(thread, status) {
  const mark = threadMark(thread);
  // When JARVIS last came to the front: a chat is old or not as of then, not as you read it.
  const [front, setFront] = useState(Date.now);
  const old = useMemo(() => isOld(mark, readSeen(), front), [mark, front]);
  const resting = old && status === "idle";

  useEffect(() => {
    const saw = () => {
      if (mark && !resting) writeSeen({ mark, at: Date.now() });
    };
    saw();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") saw();
      else setFront(Date.now());
    };
    globalThis.document?.addEventListener?.("visibilitychange", onVisibility);
    return () => globalThis.document?.removeEventListener?.("visibilitychange", onVisibility);
  }, [mark, resting]);

  const wake = useCallback(() => {
    writeSeen({ mark, at: Date.now() });
    setFront(Date.now());
  }, [mark]);
  return [resting, wake];
}
