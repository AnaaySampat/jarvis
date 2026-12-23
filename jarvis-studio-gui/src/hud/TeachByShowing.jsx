/* TeachByShowing.jsx — the phone's page for learning a task by demonstration
   (brain/memory/demonstration.ts): pick the app, do the task once while it is recorded, then
   check the steps and name it. What it saves is tested on its own page
   (pages/automations/Saying.jsx) until three verified runs promote it. Recording starts only
   here, from the user's tap: no voice command, model tool or remote request can start one. */

import { useEffect, useState } from "react";
import { Choice, Note, Voice } from "../components/page";
import Sheet from "../components/Sheet";
import { InApp, Lines, Problem, TextField } from "../pages/automations/Thing";
import { placeProblems } from "../pages/automations/steps";
import {
  cancelRecording,
  compileDemonstration,
  listRecordableApps,
  saveDemonstration,
  startRecording,
} from "../brain/memory/demonstration";
import { heldRecording, holdRecording, look } from "./demoRecording";
import { splitTriggers } from "./triggers";

/** With more apps than this, typing a few letters is quicker than scrolling. */
const SEARCH_FROM = 9;

/** `again`: the automation being shown once more {name, app, triggers}; it keeps its name. */
export function RecordDemonstration({ onSaved, onClose, again }) {
  // idle → picking → recording → review
  const [phase, setPhase] = useState(heldRecording() ? "review" : "looking");
  const [apps, setApps] = useState(null);
  const [find, setFind] = useState("");
  const [pkg, setPkg] = useState("");
  const [recording, setRecordingState] = useState(heldRecording);
  const setRecording = (rec) => {
    holdRecording(rec);
    setRecordingState(rec);
  };
  // Shown again, it keeps its words; a recording of another app has nothing to do with them.
  const known = (rec) => (rec && again?.app === rec.appLabel ? again : null);
  const nameFor = (rec) => known(rec)?.name ?? rec?.appLabel ?? "";
  const triggersFor = (rec) => known(rec)?.triggers.join(", ") ?? "";
  const [name, setName] = useState(() => nameFor(heldRecording()));
  const [triggers, setTriggers] = useState(() => triggersFor(heldRecording()));
  const [note, setNote] = useState("");

  const pickApp = async () => {
    setNote("");
    setPhase("picking");
    const list = await listRecordableApps();
    setApps(list);
    setPkg(list.find((a) => a.label === again?.app)?.packageName ?? "");
  };

  /** What a look found: the recording to review, or why there's none. */
  const show = (status) => {
    const held = heldRecording();
    if (held) {
      setRecordingState(held);
      setName(nameFor(held));
      setTriggers(triggersFor(held));
      setPhase("review");
    } else if (status.recording) {
      setPhase("recording");
    } else {
      setNote(status.finished ? "The recording was lost; try again." : "Recording stopped.");
      setPhase("idle");
    }
  };

  // A WebView reload or leaving the page mid-recording loses this state, not the native
  // recording: pick it back up.
  useEffect(() => {
    let alive = true;
    if (heldRecording()) return undefined;
    look().then((s) => {
      if (!alive) return;
      if (s?.recording || s?.finished) show(s);
      else void pickApp();
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one look, when the page opens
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `show` only sets state
  }, [phase]);

  const start = async () => {
    const out = await startRecording(pkg);
    if (out.ok) setPhase("recording");
    else setNote(out.summary || "Recording couldn't start.");
  };
  const cancel = async () => {
    await cancelRecording();
    onClose?.();
  };
  const discard = () => {
    setRecording(null);
    onClose?.();
  };
  const save = () => {
    const out = saveDemonstration(recording, name.trim(), splitTriggers(triggers));
    if (!out.ok) return setNote(out.summary);
    setRecording(null);
    onSaved?.(out.workflow?.workflowId);
  };

  const compiled =
    phase === "review" && recording
      ? compileDemonstration(recording, name.trim() || "Untitled", splitTriggers(triggers))
      : null;
  const page = { open: true, onClose };
  const tool = (label, onClick) => (
    <button type="button" className="pg-tool" onClick={onClick}>
      {label}
    </button>
  );

  if (phase === "recording") {
    return (
      <Sheet {...page} title="Recording" actions={tool("Discard", cancel)}>
        <Voice>
          Recording. Do the task in the app, then tap Finish on the red pill. I come back here with
          the steps.
        </Voice>
        <div className="pg-g3">
          <Note>Typed text and password fields are never kept.</Note>
        </div>
      </Sheet>
    );
  }

  if (compiled) {
    const { whole } = placeProblems(compiled.problems);
    const app = <InApp>{recording.appLabel}</InApp>;
    if (!compiled.ok) {
      return (
        <Sheet
          {...page}
          title="I can’t repeat this yet"
          actions={tool("Discard", discard)}
          action={{
            label: "Record again",
            onClick: () => {
              setRecording(null);
              void pickApp();
            },
          }}
        >
          <Voice>
            {whole.length
              ? whole.join(" ")
              : "The marked steps are ones I couldn’t find again by myself."}{" "}
            Go a little slower, and let each screen open first.
          </Voice>
          {app}
          <Lines lines={compiled.steps} problems={compiled.problems} />
          <Note>Nothing was saved.</Note>
        </Sheet>
      );
    }
    return (
      <Sheet
        {...page}
        title="What will you say?"
        actions={tool("Discard", discard)}
        action={{ label: "Save", go: true, disabled: !name.trim(), onClick: save }}
      >
        <TextField
          id="auto-name"
          label="I’ll do it when you ask for this"
          aria-label="Name"
          value={name}
          onChange={setName}
          placeholder="Label tomorrow’s alarm"
          maxLength={80}
        />
        <TextField
          id="auto-triggers"
          label="Other ways you say it"
          aria-label="Trigger phrases"
          value={triggers}
          onChange={setTriggers}
          placeholder="Name the alarm, swim alarm"
          hint="Put a comma between them. You can leave this empty."
          maxLength={200}
        />
        <Problem>{note}</Problem>
        {app}
        <Lines lines={compiled.steps} />
        <Note>What you typed was not kept.</Note>
      </Sheet>
    );
  }

  if (phase === "picking") {
    const q = find.trim().toLowerCase();
    const shown = (apps ?? []).filter((a) => a.label.toLowerCase().includes(q));
    return (
      <Sheet
        {...page}
        title="Which app?"
        action={
          apps?.length
            ? { label: "Start recording", go: true, disabled: !pkg, onClick: start }
            : undefined
        }
      >
        <Voice>Do the task once while I watch. Tap Finish when it’s done.</Voice>
        <Problem>{note}</Problem>
        {apps === null && <Note>Looking at your apps…</Note>}
        {apps?.length === 0 && <Note>I can’t see your apps, so I can’t record one.</Note>}
        {apps?.length >= SEARCH_FROM && (
          <label className="pg-field pg-g3">
            <input
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder="Find an app"
              aria-label="Find an app"
              autoComplete="off"
            />
          </label>
        )}
        <Choice
          label="App to record"
          options={shown.map((a) => ({ value: a.packageName, title: a.label }))}
          value={pkg}
          onPick={setPkg}
        />
        {apps?.length > 0 && shown.length === 0 && <Note>No app is called {find.trim()}.</Note>}
        <Note>Typed text and passwords are never kept.</Note>
      </Sheet>
    );
  }

  return (
    <Sheet
      {...page}
      title="Show me once"
      action={phase === "idle" ? { label: "Record again", onClick: pickApp } : undefined}
    >
      <Voice>{note || "Looking for a recording…"}</Voice>
      {phase === "idle" && (
        <div className="pg-g3">
          <Note>Nothing was saved.</Note>
        </div>
      )}
    </Sheet>
  );
}
