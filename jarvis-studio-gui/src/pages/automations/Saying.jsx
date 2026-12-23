/* Saying.jsx — one automation the user starts by asking: a task they showed JARVIS, or one it
   learned from a phone task. Its steps, its test runs as a braid of three strands, a test run
   as it happens, what turned it off, and its name and phrases. */
import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "../../components/Icon";
import { Acts, Note, Row, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { Braid } from "../../components/thread";
import { atlasEnabled } from "../../brain/memory/atlas";
import { replayWorkflow } from "../../brain/memory/demonstration";
import {
  approveFromShadow,
  listPlaybooks,
  retestWorkflow,
  updatePlaybookDetails,
} from "../../brain/memory/proceduralLearning";
import { splitTriggers } from "../../hud/triggers";
import { clockAt, dayWords } from "../dates";
import { InApp, Lines, Problem, SureSheet, TextField, ThingPage } from "./Thing";
import { nameOf, nextOf, offReason, resting, runsOf, RUNS } from "./sayingWords";
import { stoppedAt, whyOff } from "./steps";

const params = (name) => name.replace(/_/g, " ");
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export default function Saying({
  playbook: p,
  now,
  onChanged,
  onShowAgain,
  onDelete,
  onClose,
  justSaved,
}) {
  const [sheet, setSheet] = useState(null); // "more" | "test" | "words" | "runs" | "delete"
  const [run, setRun] = useState(null); // {values, done: [ok], stopping}: a run going on now
  const [said, setSaid] = useState(justSaved ? { ok: true, words: "Saved." } : null);
  const stop = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // What the snapshot leaves out: its runs. Read again whenever the snapshot is.
  const stored = useMemo(() => listPlaybooks().find((w) => w.workflowId === p.id) ?? null, [p]);
  const runs = useMemo(() => runsOf(stored), [stored]);
  const atlasOn = atlasEnabled();
  const name = nameOf(p);
  const off = p.status === "disabled";
  const ready = p.status === "promoted";
  const reason = offReason(stored);
  const broke = off ? stoppedAt(p.lines, reason) : -1;

  const settle = (out) => {
    setSaid(out.ok ? null : { ok: false, words: out.summary });
    if (out.ok) onChanged?.();
    return out.ok;
  };
  const test = async (values) => {
    stop.current = false;
    setSheet(null);
    setSaid(null);
    setRun({ values, done: [] });
    const out = await replayWorkflow(p.id, values, {
      mode: "trial",
      onStep: (_, ok) => alive.current && setRun((r) => (r ? { ...r, done: [...r.done, ok] } : r)),
      shouldStop: () => stop.current,
    });
    // It ran to its end whether this page is still open or not, so the list hears of it.
    onChanged?.();
    if (!alive.current) return;
    setRun(null);
    setSaid({ ok: out.ok, words: out.summary });
  };
  const askTest = () => (p.parameters?.length ? setSheet("test") : void test({}));
  // One that is off has to be let back in before it can be tested.
  const testAgain = () => {
    if (settle(retestWorkflow(p.id))) askTest();
  };

  if (run) {
    const at = run.done.length;
    const values = Object.values(run.values).filter(Boolean);
    return (
      <ThingPage
        name={name}
        say
        onClose={onClose}
        action={{
          label: run.stopping ? "Stopping…" : "Stop",
          careful: true,
          disabled: run.stopping,
          onClick: () => {
            stop.current = true;
            setRun((r) => ({ ...r, stopping: true }));
          },
        }}
      >
        <div className="pg-g3" role="status">
          <Voice>
            {ready ? "Doing it now" : "Testing it now"}
            {values.length ? `, with ${values.join(", ")}` : ""}.
          </Voice>
        </div>
        {p.app && <InApp>{p.app}</InApp>}
        <Lines
          lines={p.lines}
          state={(i) => (i < at ? (run.done[i] ? "done" : "failed") : i === at ? "now" : "todo")}
        />
      </ThingPage>
    );
  }

  const canTurnOn = p.status === "candidate" && p.atlas?.promotable && atlasOn;
  const testing = {
    label: ready ? "Run it now" : p.verified === RUNS - 1 ? "Run the last test" : "Test it",
    onClick: askTest,
  };
  // App Atlas: the one tap that turns a skill on from its shadow record. Only here.
  const turnOn = { label: "Turn it on", onClick: () => settle(approveFromShadow(p.id)) };
  const again = { label: "Test it", onClick: testAgain };
  const canShow = !p.template && onShowAgain;
  const [action, second] = off
    ? canShow
      ? [{ label: "Show me again", onClick: onShowAgain }, again]
      : [again]
    : canTurnOn
      ? [turnOn, testing]
      : [testing];

  return (
    <>
      <ThingPage
        name={name}
        say
        onClose={onClose}
        action={action}
        second={second}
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
        {!off && (p.status === "candidate" || p.verified >= RUNS) && (
          <div className="pg-g3">
            <Braid passed={Math.min(RUNS, p.verified)} />
          </div>
        )}
        {said && (
          <div className={`pg-g3 auto-said${said.ok ? "" : " is-bad"}`} role="status">
            <Voice>{said.words}</Voice>
          </div>
        )}
        {(!said || said.ok || !off) && (
          <div className="pg-g3">
            <Voice>{nextOf(p, atlasOn, whyOff(p.lines, reason))}</Voice>
          </div>
        )}
        {p.triggers.length > 0 && !off && (
          <div className="pg-g2">
            <Note>
              {ready ? "You can" : "Then you can"} also say{" "}
              {p.triggers.map((t) => `“${t}”`).join(" or ")}.
            </Note>
          </div>
        )}
        {p.app && <InApp>{p.app}</InApp>}
        <Lines
          lines={p.lines}
          state={
            broke >= 0 ? (i) => (i < broke ? "done" : i === broke ? "failed" : "todo") : undefined
          }
        />
        {off && !p.template && (
          <Note>
            If {p.app || "the app"} was just on another screen, test it again. If the app has
            changed, show me again.
          </Note>
        )}
        {ready && !resting(p, atlasOn) && runs.length > 0 && (
          <Note>
            I last did this {dayWords(runs[0].at, now ?? runs[0].at).toLowerCase()}
            {runs[0].ok ? "." : ", and it didn’t finish."}
          </Note>
        )}
      </ThingPage>

      {sheet === "more" && (
        <Sheet open low title="This automation" onClose={() => setSheet(null)}>
          <Row title="Change what you say" onClick={() => setSheet("words")} />
          {canShow && <Row title="Show me again" onClick={onShowAgain} />}
          <Row title="What each run did" onClick={() => setSheet("runs")} />
          <Row stop title="Delete it" onClick={() => setSheet("delete")} />
        </Sheet>
      )}
      {sheet === "test" && (
        <TestSheet
          playbook={p}
          ready={ready}
          onRun={(values) => void test(values)}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "words" && (
        <WordsSheet
          playbook={p}
          onSaved={() => {
            setSaid(null);
            onChanged?.();
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "runs" && (
        <Sheet open low title="What each run did" onClose={() => setSheet(null)}>
          {runs.length === 0 && <Note>It hasn’t run yet.</Note>}
          {runs.slice(0, 30).map((r) => (
            <Row
              key={`${r.at}-${r.words}`}
              title={r.words}
              sub={`${dayWords(r.at, now ?? r.at)}, ${clockAt(r.at)}`}
              end={
                r.ok ? (
                  <Icon name="check" size={20} className="auto-ok" />
                ) : (
                  <Icon name="close" size={20} className="auto-bad" />
                )
              }
            />
          ))}
        </Sheet>
      )}
      {sheet === "delete" && (
        <SureSheet
          title={`Delete “${name}”?`}
          go="Delete it"
          onGo={() => onDelete(p.id)}
          onClose={() => setSheet(null)}
        >
          Its {p.lines.length} steps and its test runs go for good
          {p.app ? `. Nothing changes in ${p.app}` : ""}.
        </SureSheet>
      )}
    </>
  );
}

/** What this run should type: a task that types something asks for it each time. */
function TestSheet({ playbook, ready, onRun, onClose }) {
  const [values, setValues] = useState({});
  const list = playbook.parameters || [];
  const full = list.every((x) => !x.required || (values[x.name] || "").trim());
  return (
    <Sheet
      open
      low
      title={ready ? "What should I use?" : "What should I use for the test?"}
      onClose={onClose}
    >
      <Note>I really do it in {playbook.app || "the app"}, one step at a time.</Note>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (full) onRun(values);
        }}
      >
        {list.map((x) => (
          <TextField
            key={x.name}
            id={`auto-${x.name}`}
            label={cap(params(x.name))}
            aria-label={params(x.name)}
            value={values[x.name] || ""}
            onChange={(v) => setValues((all) => ({ ...all, [x.name]: v }))}
            maxLength={200}
          />
        ))}
        <Acts>
          <button type="submit" className="pg-main" disabled={!full}>
            {ready ? "Run it" : "Start the test"}
          </button>
          <button type="button" className="pg-second" onClick={onClose}>
            Cancel
          </button>
        </Acts>
      </form>
    </Sheet>
  );
}

function WordsSheet({ playbook: p, onSaved, onClose }) {
  const [name, setName] = useState(p.name);
  const [triggers, setTriggers] = useState(p.triggers.join(", "));
  const [error, setError] = useState("");
  const save = (e) => {
    e.preventDefault();
    const out = updatePlaybookDetails(p.id, name, splitTriggers(triggers));
    if (!out.ok) return setError(out.summary);
    onSaved();
    onClose();
  };
  return (
    <Sheet open low title="What will you say?" onClose={onClose}>
      <form onSubmit={save}>
        <TextField id="auto-name" label="Name" value={name} onChange={setName} maxLength={80} />
        <TextField
          id="auto-triggers"
          label="Other ways you say it"
          aria-label="Trigger phrases"
          value={triggers}
          onChange={setTriggers}
          hint="Put a comma between them."
          maxLength={200}
        />
        <Problem>{error}</Problem>
        <Acts>
          <button type="submit" className="pg-main" disabled={!name.trim()}>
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
