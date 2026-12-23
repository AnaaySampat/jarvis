/* Mission.jsx — something JARVIS checks once a day until a date (brain/schedule/missions.ts):
   what it reads and when, and what each check found, on a thread, newest first. It only
   reads. Check now, stop and delete go through the dispatcher like any other action. */
import { useState } from "react";
import Icon from "../../components/Icon";
import { Head, Note, Row, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { Problem, SureSheet, ThingPage } from "./Thing";

const LOG_SHOWN = 10;
const low = (s) => s.charAt(0).toLowerCase() + s.slice(1);
/** A check's own day ("2026-12-15"), short enough to stand at the left of what it found. */
const dayOf = (iso) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};
/** How a check's mark is drawn. One left "started" is under way, or was cut off: neither is
 *  an answer. */
const MARK = {
  on_track: "is-past",
  done: "is-past",
  needs_attention: "is-needs",
  failed: "is-bad",
};

export default function Mission({ mission: v, runAction, onChanged, onClose }) {
  const [sheet, setSheet] = useState(null); // "more" | "stop" | "delete"
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);

  const act = async (action) => {
    setBusy(true);
    try {
      const res = await runAction({ type: "mission", do: action, match: v.id });
      setSaid(res?.summary ? { ok: res.ok !== false, words: res.summary } : null);
      return res?.ok !== false;
    } finally {
      setBusy(false);
      await onChanged();
    }
  };

  return (
    <>
      <ThingPage
        name={v.objective}
        onClose={onClose}
        action={
          v.active
            ? { label: "Check now", disabled: busy, onClick: () => void act("check") }
            : undefined
        }
        actions={
          <button
            type="button"
            className="sp-close"
            aria-label="More"
            onClick={() => setSheet("more")}
          >
            <Icon name="more" size={24} strokeWidth={2.4} />
          </button>
        }
      >
        <div className="pg-g3">
          <Voice>
            {v.active
              ? `I look ${low(v.when)}, ${v.until}, and read ${v.reads.join(" and ")}.`
              : `${v.state}. I looked ${low(v.when)}, and read ${v.reads.join(" and ")}.`}
            {v.success ? ` It’s done when: ${v.success}` : ""}
          </Voice>
        </div>
        {said && !said.ok && <Problem>{said.words}</Problem>}
        {said?.ok && (
          <div className="pg-g3" role="status">
            <Note>{said.words}</Note>
          </div>
        )}
        <Head>What I found</Head>
        {v.log.length === 0 && <Note>I haven’t looked yet.</Note>}
        {v.log.length > 0 && (
          <ol className="pg-day auto-log">
            {v.log.slice(0, LOG_SHOWN).map((e) => {
              const words = e.report || e.note;
              return (
                <li key={`${e.date}-${e.at}`} className={MARK[e.status]}>
                  <div className="pg-row">
                    <time dateTime={e.date}>{dayOf(e.date)}</time>
                    <i />
                    <span className="pg-row__text">
                      <span>{words || e.label}</span>
                      {words && (
                        <small className={e.status === "failed" ? "is-bad" : undefined}>
                          {e.label}
                          {e.report && e.note && e.note !== e.report ? `. ${e.note}` : ""}
                        </small>
                      )}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <Note>
          I only read. I never send, reply or tap anything for this.
          {v.active &&
            " I use one AI request a day and tell you with a notification, hidden on the lock screen. Checking now counts as today’s check."}
        </Note>
      </ThingPage>

      {sheet === "more" && (
        <Sheet open low title="This check" onClose={() => setSheet(null)}>
          {v.active && <Row title="Stop checking" onClick={() => setSheet("stop")} />}
          <Row stop title="Delete it" onClick={() => setSheet("delete")} />
        </Sheet>
      )}
      {sheet === "stop" && (
        <SureSheet
          title="Stop checking?"
          keep="Keep checking"
          go="Stop checking"
          busy={busy}
          onGo={() => act("stop")}
          onClose={() => setSheet(null)}
        >
          I don’t look any more. What I found stays here. To start again, ask me for it again.
        </SureSheet>
      )}
      {sheet === "delete" && (
        <SureSheet
          title={`Delete “${v.objective}”?`}
          go="Delete it"
          busy={busy}
          onGo={async () => {
            if (await act("delete")) onClose();
          }}
          onClose={() => setSheet(null)}
        >
          {v.active ? "I stop looking, and what" : "What"} I found goes for good
          {v.log.length ? `: ${v.log.length} ${v.log.length === 1 ? "check" : "checks"}` : ""}.
        </SureSheet>
      )}
    </>
  );
}
