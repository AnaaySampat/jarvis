// SelfTest.jsx — Settings ▸ Diagnostics: the self-test (MASTERPLAN F0) and the typed-intent
// log (F5's first step). Both only read: the self-test's checks change nothing on the
// phone, and the log steers nothing. Their files leave the phone only through Share.
import { useState } from "react";
import { artifactAction } from "../brain/platform";
import { clearIntentLog, intentEntries, intentSummary } from "../brain/intentLog";
import { Field, Group } from "./Sheet";

const MARK = { passed: "✓", failed: "✕", skipped: "–" };

function share(name, data) {
  return artifactAction("share", name, JSON.stringify(data, null, 2));
}

/** `onRun(inputs)` runs the checks (useBrain selfTest); absent off the phone. */
export function SelfTestGroup({ onRun, sysInfo, pcState }) {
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
      {error && <p className="sp-desc">The self-test couldn't run: {error}</p>}
      {t && (
        <>
          <p className="sp-desc" role="status">
            {t.passed} passed, {t.failed} failed, {t.skipped} skipped.
          </p>
          <ul className="sp-selftest">
            {t.results.map((c) => (
              <li key={c.id} className={`sp-selftest-${c.status}`}>
                <span aria-label={c.status}>{MARK[c.status]}</span> <strong>{c.title}</strong>
                {" — "}
                {c.detail}
              </li>
            ))}
          </ul>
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
      <p className="sp-desc">
        For two weeks, each request you make here logs what the English word lists decided (how hard
        it is, which tools to offer) beside what the model made of it. Nothing changes how JARVIS
        answers. It stays on this phone, with the first 80 characters of each request.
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
