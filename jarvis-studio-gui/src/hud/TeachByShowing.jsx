/* TeachByShowing.jsx — the Playbooks tab's phone-only controls for learning a task by
   demonstration (brain/memory/demonstration.ts): record it once, review and save it,
   then test-run it until three verified runs promote it. Recording starts only here,
   from the user's tap: no voice command, model tool or remote request can start one. */

import { useEffect, useState } from "react";
import {
  approveFromShadow,
  retestWorkflow,
  updatePlaybookDetails,
} from "../brain/memory/proceduralLearning";
import { atlasEnabled } from "../brain/memory/atlas";
import { skillName as shapeOf } from "../brain/memory/atlasSkills";
import {
  cancelRecording,
  compileDemonstration,
  listRecordableApps,
  recordingStatus,
  replayWorkflow,
  saveDemonstration,
  startRecording,
  takeRecording,
} from "../brain/memory/demonstration";

const splitTriggers = (text) =>
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

// A recording taken from native but not yet saved or discarded. Native hands it over
// once, so it lives here, not in the component: switching tabs or closing Memory
// during review unmounts the component and would lose it.
let pending = null;

// One look at the native recorder at a time, whoever asks. On a slow page two overlapped:
// the first took the recording, the second found nothing there and said "Recording stopped."
let looking = null;
const look = () => {
  looking ??= lookOnce().finally(() => {
    looking = null;
  });
  return looking;
};
async function lookOnce() {
  if (pending) return { finished: true };
  const status = await recordingStatus();
  // Into `pending` before anything asks whether the component is still there.
  if (status?.finished) pending = await takeRecording();
  return status;
}

export function RecordDemonstration({ onSaved }) {
  // idle → picking → recording → review
  const [phase, setPhase] = useState(pending ? "review" : "idle");
  const [apps, setApps] = useState([]);
  const [pkg, setPkg] = useState("");
  const [recording, setRecordingState] = useState(pending);
  const setRecording = (rec) => {
    pending = rec;
    setRecordingState(rec);
  };
  const [name, setName] = useState(pending?.appLabel ?? "");
  const [triggers, setTriggers] = useState("");
  const [note, setNote] = useState("");

  /** What a look found: the recording to review, or why there's none. */
  const show = (status) => {
    if (pending) {
      setRecordingState(pending);
      setName(pending.appLabel);
      setPhase("review");
    } else if (status.recording) {
      setPhase("recording");
    } else {
      setNote(status.finished ? "The recording was lost; try again." : "Recording stopped.");
      setPhase("idle");
    }
  };

  // A WebView reload or closing Memory mid-recording loses this state, not the
  // native recording: pick it back up.
  // ponytail: found only when Memory ▸ Playbooks is opened again; a home-screen nudge if that bites.
  useEffect(() => {
    let alive = true;
    if (pending) return undefined;
    look().then((s) => alive && (s?.recording || s?.finished) && show(s));
    return () => {
      alive = false;
    };
  }, []);

  // The WebView is paused while the user works in the other app; polling picks up
  // again when Finish brings JARVIS back.
  useEffect(() => {
    if (phase !== "recording") return undefined;
    let alive = true;
    const tick = async () => {
      const status = await look();
      if (alive && status) show(status);
    };
    const timer = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [phase]);

  const pickApp = async () => {
    setNote("");
    setPhase("picking");
    const list = await listRecordableApps();
    setApps(list);
    setPkg(list[0]?.packageName ?? "");
  };
  const start = async () => {
    const out = await startRecording(pkg);
    if (out.ok) setPhase("recording");
    else setNote(out.summary || "Recording couldn't start.");
  };
  const cancel = async () => {
    await cancelRecording();
    setPhase("idle");
  };
  const save = () => {
    const out = saveDemonstration(recording, name.trim(), splitTriggers(triggers));
    if (!out.ok) return setNote(out.summary);
    setNote(
      `Saved “${name.trim()}”. Test-run it below three times; after that, just say “run ${name.trim()}”.`,
    );
    setRecording(null);
    setTriggers("");
    setPhase("idle");
    onSaved?.(out.workflow?.workflowId);
  };

  const compiled =
    phase === "review" && recording
      ? compileDemonstration(recording, name.trim() || "Untitled", splitTriggers(triggers))
      : null;

  return (
    <div className="memx-teach">
      {phase === "idle" && (
        <button type="button" className="memx-open" onClick={pickApp}>
          Record a demonstration
        </button>
      )}
      {phase === "picking" && (
        <div className="memx-add">
          <select value={pkg} onChange={(e) => setPkg(e.target.value)} aria-label="App to record">
            {apps.map((a) => (
              <option key={a.packageName} value={a.packageName}>
                {a.label}
              </option>
            ))}
          </select>
          <button type="button" disabled={!pkg} onClick={start}>
            Start
          </button>
          <button type="button" className="memx-open" onClick={() => setPhase("idle")}>
            Cancel
          </button>
        </div>
      )}
      {phase === "recording" && (
        <div className="memx-row">
          <span className="memx-text">
            Recording. Do the task in the app, then tap Finish on the red pill. Typed text and
            password fields are never kept.
          </span>
          <button type="button" className="memx-open" onClick={cancel}>
            Discard
          </button>
        </div>
      )}
      {phase === "review" && compiled && (
        <div className="memx-card">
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
          <div className="memx-add">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="Name"
              placeholder="Name, e.g. label tomorrow's alarm"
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
            <button type="button" disabled={!compiled.ok || !name.trim()} onClick={save}>
              Save
            </button>
            <button
              type="button"
              className="memx-open"
              onClick={() => {
                setRecording(null);
                setPhase("idle");
              }}
            >
              Discard
            </button>
          </div>
        </div>
      )}
      {note && <p className="memx-steps">{note}</p>}
    </div>
  );
}

const words = (name) => name.replace(/_/g, " ");

/** A skill App Atlas learned from your phone tasks: what it answers and where it stands. */
function learnedStep(p) {
  const shape = `“${shapeOf(p.template)}”`;
  const asks = p.brink ? `, asking you before it presses “${p.brink}”` : "";
  if (p.status !== "disabled" && !atlasEnabled())
    return `App Atlas is off, so JARVIS doesn't use this for requests like ${shape}. Turn App Atlas on above to use it.`;
  if (p.status === "promoted")
    return `Ready. Say something like ${shape} and JARVIS does it${asks}.`;
  if (p.status === "candidate") {
    const a = p.atlas;
    const record = a?.observed
      ? `Matched what you did ${a.matches} of ${a.observed} times.`
      : "Learned from one of your phone tasks; JARVIS checks it against the next ones.";
    const left = 3 - p.verified;
    return `Learning ${shape}${asks}. ${record} ${a?.promotable ? "You can turn it on now." : `Or test-run it ${left} more ${left === 1 ? "time" : "times"}.`}`;
  }
  return "Off: the app's screens changed. JARVIS learns it again the next time it does this task.";
}

/** What the card says to do next, by status. */
function nextStep(p) {
  if (p.template) return learnedStep(p);
  const say = `“run ${p.name}”${p.triggers.length ? ` or “${p.triggers[0]}”` : ""}`;
  if (p.status === "promoted") return `Ready. Say ${say} and JARVIS does it, checking each step.`;
  if (p.status === "candidate") {
    const left = 3 - p.verified;
    return `Learning: ${p.verified}/3 verified test runs. ${left} more and you can just say ${say}.`;
  }
  return "Off after a run that didn't go as recorded. If the app was just on another screen, test it again; if the app changed, record it again.";
}

/**
 * A recorded playbook's card body on the phone: what to do next, its steps, renaming
 * and its trigger phrases, testing a disabled one again, and the test run (open from
 * the start right after saving, so the first test is one tap away).
 */
export function PlaybookDetails({ playbook: p, justSaved, onChanged }) {
  const [showSteps, setShowSteps] = useState(Boolean(justSaved));
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.name);
  const [triggers, setTriggers] = useState(p.triggers.join(", "));
  const [note, setNote] = useState("");

  const saveEdit = () => {
    const out = updatePlaybookDetails(p.id, name, splitTriggers(triggers));
    setNote(out.ok ? "" : out.summary);
    if (out.ok) {
      setEditing(false);
      onChanged?.();
    }
  };
  const retest = () => {
    const out = retestWorkflow(p.id);
    setNote(out.summary);
    if (out.ok) onChanged?.();
  };
  // App Atlas: the one tap that turns a skill on from its shadow record. Only here.
  const turnOn = () => {
    const out = approveFromShadow(p.id);
    // The card itself says it is on, for as long as it is.
    setNote(out.ok ? "" : out.summary);
    if (out.ok) onChanged?.();
  };

  return (
    <>
      <p className="memx-steps">{nextStep(p)}</p>
      {p.lines.length > 0 && (
        <button type="button" className="memx-open" onClick={() => setShowSteps((v) => !v)}>
          {showSteps ? "Hide steps" : `Show ${p.lines.length} steps`}
        </button>
      )}
      {showSteps && (
        <ol className="memx-steps">
          {p.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      )}
      {editing ? (
        <div className="memx-card">
          <div className="memx-add">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="Name"
              maxLength={80}
            />
          </div>
          <div className="memx-add">
            <input
              value={triggers}
              onChange={(e) => setTriggers(e.target.value)}
              aria-label="Trigger phrases"
              placeholder="Also run it when I say… (comma-separated)"
              maxLength={200}
            />
            <button type="button" disabled={!name.trim()} onClick={saveEdit}>
              Save
            </button>
            <button
              type="button"
              className="memx-open"
              onClick={() => {
                setEditing(false);
                setName(p.name);
                setTriggers(p.triggers.join(", "));
                setNote("");
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="memx-open" onClick={() => setEditing(true)}>
          Rename / phrases
        </button>
      )}
      {p.status === "candidate" && p.atlas?.promotable && atlasEnabled() && (
        <button type="button" className="memx-open" onClick={turnOn}>
          Turn on
        </button>
      )}
      {p.status === "disabled" && (
        <button type="button" className="memx-open" onClick={retest}>
          Test again
        </button>
      )}
      {(p.status === "candidate" || p.status === "promoted") && (
        <TestRun
          playbook={p}
          onNote={setNote}
          onDone={onChanged}
          initiallyOpen={Boolean(justSaved)}
        />
      )}
      {note && <p className="memx-steps">{note}</p>}
    </>
  );
}

/** A candidate's (or verified workflow's) test run, with values for its parameters. How it
 *  ended goes to the card ([onNote]): a failed run can switch the playbook off, which takes
 *  this away. */
function TestRun({ playbook, onNote, onDone, initiallyOpen = false }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [values, setValues] = useState({});
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState([]);
  const params = playbook.parameters || [];
  const ready = params.every((p) => !p.required || (values[p.name] || "").trim());

  const run = async () => {
    setRunning(true);
    setLines([]);
    onNote("");
    const out = await replayWorkflow(playbook.id, values, {
      mode: "trial",
      onStep: (line, ok) => setLines((l) => [...l, `${ok ? "✓" : "✗"} ${line}`]),
    });
    setRunning(false);
    onNote(out.summary);
    onDone?.();
  };

  if (!open) {
    return (
      <button type="button" className="memx-open" onClick={() => setOpen(true)}>
        {playbook.status === "promoted" ? "Run" : `Test run (${playbook.verified}/3)`}
      </button>
    );
  }
  return (
    <div className="memx-card">
      {params.map((p) => (
        <div className="memx-add" key={p.name}>
          <input
            value={values[p.name] || ""}
            onChange={(e) => setValues((v) => ({ ...v, [p.name]: e.target.value }))}
            aria-label={words(p.name)}
            placeholder={`${words(p.name)} for this run`}
            maxLength={200}
          />
        </div>
      ))}
      <div className="memx-add">
        <button type="button" disabled={running || !ready} onClick={run}>
          {running ? "Running…" : "Run"}
        </button>
        <button
          type="button"
          className="memx-open"
          disabled={running}
          onClick={() => setOpen(false)}
        >
          Close
        </button>
      </div>
      {lines.length > 0 && (
        <ol className="memx-steps">
          {lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
