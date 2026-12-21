// SelfTest.jsx — Settings ▸ Diagnostics: the self-test (MASTERPLAN F0), its overnight run
// (idea 11, SelfTestNight.kt), the overnight look at failed tasks (LessonsNight.kt) and the typed-intent log (F5's first step). The button's
// checks change nothing on the phone; the overnight run steps the media volume once and
// puts it back; the log steers nothing. Their files leave the phone only through Share.
import { useEffect, useState } from "react";
import { artifactAction } from "../brain/platform";
import { clearIntentLog, intentEntries, intentSummary } from "../brain/intentLog";
import { nightlySelfTest } from "../brain/selfTest";
import { lessonsSwitch } from "../brain/lessonsNight";
import { Field, Group, More, Toggle } from "./Sheet";

const MARK = { passed: "✓", failed: "✕", skipped: "–" };

function share(name, data) {
  return artifactAction("share", name, JSON.stringify(data, null, 2));
}

function Results({ results }) {
  return (
    <ul className="sp-selftest">
      {results.map((c) => (
        <li key={c.id} className={`sp-selftest-${c.status}`}>
          <span aria-label={c.status}>{MARK[c.status]}</span> <strong>{c.title}</strong>
          {" — "}
          {c.detail}
        </li>
      ))}
    </ul>
  );
}

/** Today's local date, as the phone names a night ("2026-12-16"). */
function localDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "Last night" for the night that ended this morning, else the night's date. */
function nightLabel(night, today) {
  if (night === today) return "Last night";
  const [y, m, d] = String(night ?? "")
    .split("-")
    .map(Number);
  if (!y || !m || !d) return "Last run";
  const when = new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
  return `Night of ${when}`;
}

/** "9 passed, 1 skipped": only the counts that aren't zero. */
function counts(t) {
  const parts = [
    [t.passed, "passed"],
    [t.failed, "failed"],
    [t.skipped, "skipped"],
  ]
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`);
  return parts.length ? parts.join(", ") : "nothing ran";
}

/** The overnight switch (SelfTestNight.kt) and the last night it kept. Null off the phone;
 *  on the phone, a switch that can't be read says so instead of vanishing. */
function Overnight({ now = () => new Date(), onPhone = false }) {
  const [state, setState] = useState(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void nightlySelfTest("get").then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);
  if (state === null && onPhone)
    return (
      <div className="sp-field">
        <p className="sp-desc" role="status">
          Couldn&apos;t read the overnight self-test&apos;s switch from the phone. Close and reopen
          Settings to try again.
        </p>
      </div>
    );
  if (!state) return null;
  const set = async (on) => {
    setBusy(true);
    const next = await nightlySelfTest(on ? "on" : "off");
    if (next) setState(next);
    setBusy(false);
  };
  const last = state.nights[0];
  const t = last?.self_test;
  return (
    <>
      <Toggle
        label="Also run it overnight"
        hint={
          state.enabled
            ? "On. Once a night between 1 and 5 am, while the phone charges unused, with JARVIS closed. A morning notification only if something failed."
            : "Off. When on, JARVIS runs the checks that are safe with nobody watching once a night (1–5 am) while the phone charges unused, and keeps the last 7 nights here."
        }
        checked={state.enabled}
        onChange={(on) => {
          if (!busy) void set(on);
        }}
      />
      {t && (
        <div className="sp-field">
          <p className="sp-desc" role="status">
            {nightLabel(t.night, localDate(now()))}: {counts(t)}.
          </p>
          <More label="What it checked">
            <Results results={t.results} />
          </More>
          <button
            type="button"
            className="sp-btn"
            onClick={() => void share(`jarvis-self-test-${t.night || "night"}.json`, last)}
          >
            Share that night
          </button>
        </div>
      )}
      <div className="sp-field">
        <More label="What runs at night">
          No light, sound, vibration or screen: the torch, a timer, the TV and PC links and
          playbooks are listed as skipped, with why. It reads the same permissions, wake word and
          keys as the button, asks the decision core over JNI, and steps the media volume once (only
          when nothing is playing), reads it back and puts it back. Never twice in a night, and a
          night that was interrupted isn&apos;t run again. No model is called.
        </More>
      </div>
    </>
  );
}

/** The nightly look at what failed (LessonsNight.kt). Null off the phone; on the phone, a
 *  switch that can't be read says so instead of vanishing. */
function FailedTasks({ onPhone = false }) {
  const [on, setOn] = useState(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void lessonsSwitch("get").then((s) => live && setOn(s));
    return () => {
      live = false;
    };
  }, []);
  if (on === null && onPhone)
    return (
      <div className="sp-field">
        <p className="sp-desc" role="status">
          Couldn&apos;t read the switch for learning from failed tasks. Close and reopen Settings to
          try again.
        </p>
      </div>
    );
  if (on === undefined || on === null) return null;
  const set = async (next) => {
    setBusy(true);
    const now = await lessonsSwitch(next ? "on" : "off");
    if (now !== null) setOn(now);
    setBusy(false);
  };
  return (
    <>
      <Toggle
        label="Learn from failed tasks overnight"
        hint={
          on
            ? "On. Once a night between 1 and 5 am, while the phone charges unused and is online, your AI model looks at what failed and may suggest a lesson. Suggestions wait in Memory ▸ Lessons and do nothing until you turn them on."
            : "Off. When on, your AI model looks once a night (1–5 am) at what failed, while the phone charges unused, and may suggest a lesson for you to turn on in Memory ▸ Lessons."
        }
        checked={on}
        onChange={(next) => {
          if (!busy) void set(next);
        }}
      />
      <div className="sp-field">
        <More label="What the model is told">
          One request a night, from the same free quota as your chats, and only when something
          failed twice in the same place. It gets the app&apos;s name, the tool, the model and a
          short code for what went wrong, from the last 30 days. Never what you asked, what was on
          the screen, a message or a contact. It can only pick from a fixed list of lessons.
        </More>
      </div>
    </>
  );
}

/** `onRun(inputs)` runs the checks (useBrain selfTest); absent off the phone. `onPhone`:
 *  running in the phone app, where an unreadable overnight switch is an error to show.
 *  `now` is for tests. */
export function SelfTestGroup({ onRun, sysInfo, pcState, now, onPhone = false }) {
  const [running, setRunning] = useState(false);
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");
  if (!onRun) return null;
  const run = async () => {
    setRunning(true);
    setError("");
    try {
      setFile(await onRun({ sysInfo, pcState: pcState || "" }));
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setRunning(false);
    }
  };
  const t = file?.self_test;
  return (
    <Group title="Self-test">
      <Field hint="Ten checks that need nothing from you and change nothing on the phone: the core, storage, the Android bridge, permissions, the wake word, your keys, one tool run (the time) and the PC link.">
        <button type="button" className="sp-btn" onClick={run} disabled={running}>
          {running ? "Running…" : t ? "Run again" : "Run self-test"}
        </button>
      </Field>
      <Overnight now={now} onPhone={onPhone} />
      <FailedTasks onPhone={onPhone} />
      {error && (
        <div className="sp-field">
          <p className="sp-desc">The self-test couldn&apos;t run: {error}</p>
        </div>
      )}
      {t && (
        <>
          {/* Inside a field: straight in the card, the rows sat flush with its edge
              (device run 2026-12-17). */}
          <div className="sp-field">
            <p className="sp-desc" role="status">
              {t.passed} passed, {t.failed} failed, {t.skipped} skipped.
            </p>
            <Results results={t.results} />
          </div>
          <Field hint="Saved as JSON shaped like the foundation evidence ledger. Not live runs: the foundation gate doesn't count it.">
            <button
              type="button"
              className="sp-btn"
              onClick={() => void share("jarvis-self-test.json", file)}
            >
              Share results
            </button>
          </Field>
        </>
      )}
    </Group>
  );
}

const groupsLine = (counts) =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([g, n]) => `${g} ${n}`)
    .join(", ");

/** What the word lists decided beside what the model made of each request. */
export function IntentLogGroup() {
  const [entries, setEntries] = useState(() => intentEntries());
  const s = intentSummary(entries);
  return (
    <Group title="Typed intent (logging)">
      <div className="sp-field">
        <p className="sp-desc">
          For two weeks, each request you make here logs what the English word lists decided (how
          hard it is, which tools to offer) beside what the model made of it. Nothing changes how
          JARVIS answers. It stays on this phone, with the first 80 characters of each request.
        </p>
        {s.turns === 0 ? (
          <p className="sp-desc">Nothing logged yet.</p>
        ) : (
          <ul className="sp-selftest">
            <li>
              {s.turns} requests; the model rated {s.labelled}.
            </li>
            <li>
              Class differed on {s.class_differs}: the words rated {s.words_lighter} lighter and{" "}
              {s.words_heavier} heavier than the model.
            </li>
            <li>
              {s.missed_turns} needed tools the words didn't offer
              {s.missed_turns ? ` (${groupsLine(s.missed_by_group)})` : ""}.
            </li>
            <li>
              {s.unused_turns} were offered tools they didn't use
              {s.unused_turns ? ` (${groupsLine(s.unused_by_group)})` : ""}.
            </li>
          </ul>
        )}
      </div>
      <Field>
        <button
          type="button"
          className="sp-btn"
          disabled={!entries.length}
          onClick={() => void share("jarvis-intent-log.json", { summary: s, entries })}
        >
          Share log
        </button>{" "}
        <button
          type="button"
          className="sp-btn"
          disabled={!entries.length}
          onClick={() => {
            clearIntentLog();
            setEntries(intentEntries());
          }}
        >
          Clear
        </button>
      </Field>
    </Group>
  );
}
