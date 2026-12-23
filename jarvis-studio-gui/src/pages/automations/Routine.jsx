/* Routine.jsx — one routine: when it runs as a sentence, what it does in the user's own words,
   running it now, and making a new one. routines.ts checks every save; when it refuses, its
   words show here and nothing changes. */
import { useState } from "react";
import Icon from "../../components/Icon";
import { Acts, Note, Q, Row } from "../../components/page";
import Sheet from "../../components/Sheet";
import { saveRoutine } from "../../brain/schedule/routines";
import { runRoutine } from "../../hud/homeData";
import RoutineWords from "./RoutineWords";
import { Problem, SureSheet, TextField, ThingPage } from "./Thing";
import { cap, draftOf, inputOf } from "./routineDraft";

const WHAT_MAX = 600;
const BUSY = new Set(["thinking", "working", "speaking"]);

export function Routine({ routine: r, today, status, runAction, onSend, onRan, onSaved, onClose }) {
  const [sheet, setSheet] = useState(null); // "more" | "name" | "what" | "delete"
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const d = draftOf(r);

  /** Saves the change; returns what refused it, or "". */
  const change = (patch) => {
    const res = saveRoutine(inputOf({ ...d, ...patch }), r.name);
    if (res.ok) onSaved(res.routine);
    return res.ok ? "" : res.summary;
  };
  const run = async () => {
    setStarting(true);
    try {
      const res = await runRoutine(runAction, onSend, r.name);
      if (res?.ok) onRan();
      else setError(res?.summary || "That didn’t start.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <ThingPage
        name={cap(r.name)}
        onClose={onClose}
        action={{ label: "Run it now", onClick: run, disabled: starting || BUSY.has(status) }}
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
        <RoutineWords d={d} onPc={r.origin === "pc"} onChange={(patch) => setError(change(patch))}>
          <button type="button" className="auto-what" onClick={() => setSheet("what")}>
            <Q>{r.prompt}</Q>
          </button>
        </RoutineWords>
        <Problem>{error}</Problem>
        <Note>
          Tap any of this to change it. {r.lastRun === today && "It ran today. "}You can{" "}
          {d.when === "ask" ? "always" : "also"} say <Q>Run {r.name}</Q>.
        </Note>
      </ThingPage>

      {sheet === "more" && (
        <Sheet open low title="This automation" onClose={() => setSheet(null)}>
          <Row title="Rename it" onClick={() => setSheet("name")} />
          <Row title="Change what it does" onClick={() => setSheet("what")} />
          <Row stop title="Delete it" onClick={() => setSheet("delete")} />
        </Sheet>
      )}
      {(sheet === "name" || sheet === "what") && (
        <TextSheet
          key={sheet}
          what={sheet === "what"}
          text={sheet === "what" ? r.prompt : r.name}
          onSave={(text) => change(sheet === "what" ? { prompt: text } : { name: text })}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "delete" && (
        <SureSheet
          title={`Delete “${cap(r.name)}”?`}
          go="Delete it"
          onGo={async () => {
            const res = await runAction({ type: "routine", do: "remove", name: r.name });
            if (res?.ok === false) setError(res.summary);
            else onSaved(null);
          }}
          onClose={() => setSheet(null)}
        >
          {d.when === "ask"
            ? "What it does and its name go for good."
            : "It stops running, and what it does goes for good."}
        </SureSheet>
      )}
    </>
  );
}

/** One of the routine's own texts. */
function TextSheet({ what, text, onSave, onClose }) {
  const [value, setValue] = useState(text);
  const [error, setError] = useState("");
  const save = (e) => {
    e.preventDefault();
    const refused = onSave(value);
    if (refused) setError(refused);
    else onClose();
  };
  return (
    <Sheet open low title={what ? "What should I do?" : "What’s it called?"} onClose={onClose}>
      <form onSubmit={save}>
        <label className="pg-field pg-g3">
          {what ? (
            <textarea
              rows={5}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-label="Steps"
              maxLength={WHAT_MAX}
            />
          ) : (
            <input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-label="Routine name"
              maxLength={60}
              autoComplete="off"
            />
          )}
        </label>
        <Problem>{error}</Problem>
        <Acts>
          <button type="submit" className="pg-main" disabled={!value.trim() || value === text}>
            Save
          </button>
          <button type="button" className="pg-second" onClick={onClose}>
            Cancel
          </button>
        </Acts>
      </form>
    </Sheet>
  );
}

/** `when`: what the user said starts it ("ask", "time", "home"). Nothing is saved until Save. */
export function NewRoutine({ when, onSaved, onClose }) {
  const [d, setDraft] = useState(() => ({
    ...draftOf(null),
    when,
    ...(when === "time" ? { time: "08:00" } : {}),
  }));
  const [error, setError] = useState("");
  const set = (patch) => {
    setError("");
    setDraft((now) => ({ ...now, ...patch }));
  };
  const save = (e) => {
    e.preventDefault();
    const res = saveRoutine(inputOf(d));
    if (res.ok) onSaved(res.routine);
    else setError(res.summary);
  };
  return (
    <Sheet
      open
      title="New automation"
      onClose={onClose}
      action={{
        label: "Save",
        go: true,
        form: "auto-new",
        disabled: !d.name.trim() || !d.prompt.trim(),
      }}
    >
      <form id="auto-new" onSubmit={save}>
        <TextField
          id="auto-routine-name"
          label="What’s it called?"
          aria-label="Routine name"
          value={d.name}
          onChange={(name) => set({ name })}
          placeholder="Bedtime"
          maxLength={60}
        />
        <RoutineWords d={d} onChange={set}>
          <div className="pg-field pg-g2">
            <textarea
              rows={3}
              value={d.prompt}
              onChange={(e) => set({ prompt: e.target.value })}
              placeholder="Turn on Do Not Disturb and set an alarm for 7"
              aria-label="Steps"
              maxLength={WHAT_MAX}
            />
          </div>
        </RoutineWords>
        <Problem>{error}</Problem>
      </form>
      <Note>
        Tap an underlined word to change it. You can always say{" "}
        <Q>Run {d.name.trim() || "bedtime"}</Q>.
      </Note>
    </Sheet>
  );
}
