/* useDo.js — pressing something on a page that JARVIS then does: through the app's one way to
   run an action (`runAction`, quietly: it isn't a turn of the conversation), with what came of
   it in JARVIS's own words for the page to show. */
import { useCallback, useEffect, useRef, useState } from "react";

/** `[run, said, busy]`. `run(spec, {show})` resolves to the result; `said` is `{text, bad}` or
 *  null. `show: false` keeps a success to itself (the page shows it changed another way). */
export function useDo(runAction) {
  const [said, setSaid] = useState(null);
  const [busy, setBusy] = useState(0);
  const turn = useRef(0);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const run = useCallback(
    async (spec, { show = true } = {}) => {
      const mine = ++turn.current;
      setSaid(null);
      setBusy((n) => n + 1);
      const result = (await runAction(spec, { quiet: true })) ?? {
        ok: false,
        summary: "I’m not ready yet. Try again in a moment.",
      };
      if (here.current) {
        setBusy((n) => n - 1);
        // Only the newest press speaks.
        if (mine === turn.current && (!result.ok || show))
          setSaid({
            text: result.summary || (result.ok ? "" : "That didn’t work."),
            bad: !result.ok,
          });
      }
      return result;
    },
    [runAction],
  );
  return [run, said, busy > 0];
}
