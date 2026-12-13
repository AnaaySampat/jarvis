/* LearnFromTasks.jsx — the Playbooks tab's "Learn from my phone tasks" switch and the
   phone tasks it kept (brain/memory/operatorTraces.ts, MASTERPLAN F6). Off until the user
   turns it on; off deletes everything kept. A kept task becomes a playbook only from the
   tap here, and that playbook is a candidate like a recorded one: three verified test
   runs before it can run on its own. */

import { useEffect, useState } from "react";
import {
  assessTraces,
  coverageLine,
  defaultPlaybookName,
  forgetAllTraces,
  forgetTrace,
  listTraces,
  makePlaybookFromTrace,
  setTracing,
  traceStatus,
} from "../brain/memory/operatorTraces";

const splitTriggers = (text) =>
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

const when = (ms) => {
  try {
    return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
};

function TraceRow({ item, onSaved, onForget }) {
  const { trace, compiled } = item;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(() => defaultPlaybookName(trace));
  const [triggers, setTriggers] = useState("");
  const [note, setNote] = useState("");
  const save = async () => {
    const out = await makePlaybookFromTrace(trace, name.trim(), splitTriggers(triggers));
    if (!out.ok) return setNote(out.summary);
    onSaved?.(out.workflow?.workflowId, name.trim());
  };
  return (
    <div className="memx-card">
      <div className="memx-row">
        <span className="memx-text">{defaultPlaybookName(trace)}</span>
        <span className="memx-meta">
          {trace.appLabel} · {when(trace.finishedAt)}
        </span>
        <button type="button" className="memx-open" onClick={() => setOpen(!open)}>
          {open ? "Hide" : compiled.ok ? "Make playbook" : "Why not"}
        </button>
        <button type="button" className="memx-open" onClick={() => onForget(trace.id)}>
          Forget
        </button>
      </div>
      {open && (
        <>
          <ol className="memx-steps">
            {compiled.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          {compiled.problems.length > 0 && (
            <ul className="memx-steps memx-problems">
              {compiled.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {compiled.ok && (
            <>
              <div className="memx-add">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  aria-label="Playbook name"
                  maxLength={80}
                />
              </div>
              <div className="memx-add">
                <input
                  value={triggers}
                  onChange={(e) => setTriggers(e.target.value)}
                  aria-label="Trigger phrases"
                  placeholder="When you say… (comma-separated, optional)"
                  maxLength={200}
                />
                <button type="button" disabled={!name.trim()} onClick={save}>
                  Save
                </button>
              </div>
            </>
          )}
          {note && <p className="memx-steps">{note}</p>}
        </>
      )}
    </div>
  );
}

/** The switch and, when it is on, what each kept task would compile to. */
async function load() {
  const s = await traceStatus();
  return { s, list: s.enabled ? assessTraces(await listTraces()) : [] };
}

export function LearnFromTasks({ onSaved }) {
  const [status, setStatus] = useState(null);
  const [assessed, setAssessed] = useState([]);
  const [shown, setShown] = useState(false);
  const [note, setNote] = useState("");

  const apply = ({ s, list }) => {
    setStatus(s);
    setAssessed(list);
  };
  const refresh = async () => apply(await load());

  useEffect(() => {
    let alive = true;
    load().then((r) => alive && apply(r));
    return () => {
      alive = false;
    };
  }, []);

  if (!status?.available) return null;

  const toggle = async (enabled) => {
    const out = await setTracing(enabled);
    setNote(out.ok ? "" : out.summary || "That didn't change.");
    await refresh();
  };
  const forget = async (id) => {
    await forgetTrace(id);
    await refresh();
  };
  const forgetAll = async () => {
    await forgetAllTraces();
    setShown(false);
    await refresh();
  };

  return (
    <div className="memx-teach">
      <label className="memx-digest">
        <input
          type="checkbox"
          checked={status.enabled}
          onChange={(e) => toggle(e.target.checked)}
        />
        <span>
          Learn from my phone tasks: keep the steps of tasks JARVIS finishes on this phone, so
          one can become a playbook. Kept: what you asked for and which controls it used, never
          the text it typed, the words on screen or passwords, for 14 days, on this phone only.
        </span>
      </label>
      {status.enabled && (
        <div className="memx-row">
          <span className="memx-text">{coverageLine(assessed)}</span>
          {assessed.length > 0 && (
            <>
              <button type="button" className="memx-open" onClick={() => setShown(!shown)}>
                {shown ? "Hide" : `Show ${assessed.length}`}
              </button>
              <button type="button" className="memx-open" onClick={forgetAll}>
                Forget all
              </button>
            </>
          )}
        </div>
      )}
      {status.enabled &&
        shown &&
        assessed.map((item) => (
          <TraceRow
            key={item.trace.id}
            item={item}
            onForget={forget}
            onSaved={(id, name) => {
              setNote(
                `Saved “${name}”. Test-run it below three times; after that, just say “run ${name}”.`,
              );
              refresh();
              onSaved?.(id);
            }}
          />
        ))}
      {note && <p className="memx-steps">{note}</p>}
    </div>
  );
}
