/* Learn.jsx — what JARVIS does with a phone task after it finished: forget it, keep its steps
   so one can become an automation (operatorTraces.ts), or also learn to repeat it by itself
   (App Atlas, atlas.ts). Two switches underneath, one choice here: the second needs the
   first. The kept tasks are listed under it. */
import { useState } from "react";
import { Choice, Head, Note, Q, Row, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { setAtlasEnabled } from "../../brain/memory/atlas";
import { atlasAppCounts, skillName } from "../../brain/memory/atlasSkills";
import {
  defaultPlaybookName,
  forgetAllTraces,
  forgetTrace,
  makePlaybookFromTrace,
  setTracing,
} from "../../brain/memory/operatorTraces";
import { splitTriggers } from "../../hud/triggers";
import { dayWords } from "../dates";
import { InApp, Lines, Problem, SureSheet, TextField } from "./Thing";
import { learnMode } from "./learnMode";
import { placeProblems } from "./steps";

const OPTIONS = [
  { value: "forget", title: "Forget how I did it" },
  {
    value: "keep",
    title: "Keep the steps for 14 days",
    sub: "So you can turn one into an automation",
  },
  {
    value: "repeat",
    title: "Learn to repeat it",
    sub: "Takes seconds and no AI. I ask before I press Send, and I never pay.",
  },
];

const tasks = (n) => (n === 1 ? "1 task" : `${n} tasks`);

export default function Learn({ learning, now, reload, onChanged, onOpen, onClose }) {
  const [sure, setSure] = useState(null); // "off" | "all"
  const [error, setError] = useState("");
  const mode = learnMode(learning);
  const kept = learning.kept;
  const counts = mode === "repeat" ? atlasAppCounts() : [];

  const choose = async (next) => {
    setError("");
    const keep = next !== "forget";
    if (keep !== learning.enabled) {
      const out = await setTracing(keep);
      if (!out.ok) return setError(out.summary || "That didn’t change.");
    }
    setAtlasEnabled(next === "repeat");
    onChanged();
    await reload();
  };

  return (
    <>
      <Sheet open title="After a phone task" onClose={onClose}>
        <Voice>When I finish something in another app for you, I can:</Voice>
        <Choice
          label="After a phone task"
          options={OPTIONS}
          value={mode}
          onPick={(v) => {
            if (v === mode) return;
            if (v === "forget" && kept.length) setSure("off");
            else void choose(v);
          }}
        />
        <Problem>{error}</Problem>
        <Note>
          I never keep what I typed, the words on the screen or passwords. What I do keep, with what
          you asked for, stays on this phone.
        </Note>
        {mode === "repeat" && (
          <>
            <Head>What I can repeat</Head>
            {counts.map(({ app, count }) => (
              <Row key={app} title={app} sub={count === 1 ? "1 thing" : `${count} things`} />
            ))}
            <Note>
              {counts.length
                ? "Each is under “When you say it”. It runs by itself after three test runs, or once you turn it on."
                : "Nothing yet. The next task I finish in an app is the first."}
            </Note>
          </>
        )}
        {learning.enabled && (
          <>
            <Head>Tasks I’ve kept</Head>
            {kept.map(({ trace, compiled }) => (
              <Row
                key={trace.id}
                title={defaultPlaybookName(trace)}
                sub={`${trace.appLabel}, ${dayWords(trace.finishedAt, now).toLowerCase()}${
                  compiled.ok ? "" : ". I can’t repeat this one"
                }`}
                onClick={() => onOpen(trace.id)}
              />
            ))}
            {kept.length === 0 && <Note>None yet. The next one I finish shows up here.</Note>}
            {kept.length > 0 && (
              <button
                type="button"
                className="pg-link pg-link--stop"
                onClick={() => setSure("all")}
              >
                Forget all of them
              </button>
            )}
          </>
        )}
      </Sheet>
      {sure === "off" && (
        <SureSheet
          title="Forget how I did them?"
          keep="Keep them"
          go="Forget them"
          onGo={() => choose("forget")}
          onClose={() => setSure(null)}
        >
          The steps of {tasks(kept.length)} go for good, and I keep none from now on. Automations
          you already have stay.
        </SureSheet>
      )}
      {sure === "all" && (
        <SureSheet
          title={`Forget ${tasks(kept.length)}?`}
          keep="Keep them"
          go="Forget them"
          onGo={async () => {
            const out = await forgetAllTraces();
            if (!out.ok) setError(out.summary || "I couldn’t forget them. Try again.");
            await reload();
          }}
          onClose={() => setSure(null)}
        >
          Their steps go for good. Automations you already have stay, and I keep the steps of the
          next task again.
        </SureSheet>
      )}
    </>
  );
}

/** One kept task: its steps, and making it an automation, or why that can't be. */
export function KeptTask({ item, onSaved, onForgotten, onClose }) {
  const { trace, compiled } = item;
  const [name, setName] = useState(() => defaultPlaybookName(trace));
  const [triggers, setTriggers] = useState("");
  const [error, setError] = useState("");
  const [sure, setSure] = useState(false);
  const { whole } = placeProblems(compiled.problems);
  const template = compiled.candidate?.atlas?.template;

  const save = async () => {
    const out = await makePlaybookFromTrace(trace, name.trim(), splitTriggers(triggers));
    if (!out.ok) return setError(out.summary);
    onSaved(out.workflow?.workflowId);
  };
  const forget = async () => {
    const out = await forgetTrace(trace.id);
    if (!out.ok) return setError(out.summary || "I couldn’t forget it. Try again.");
    onForgotten();
  };

  return (
    <>
      <Sheet
        open
        title={compiled.ok ? "What will you say?" : "I can’t repeat this yet"}
        onClose={onClose}
        actions={
          <button type="button" className="pg-tool" onClick={() => setSure(true)}>
            Forget it
          </button>
        }
        action={
          compiled.ok
            ? { label: "Save", go: true, disabled: !name.trim(), onClick: save }
            : undefined
        }
      >
        {compiled.ok ? (
          <>
            <TextField
              id="auto-name"
              label="I’ll do it when you ask for this"
              aria-label="Name"
              value={name}
              onChange={setName}
              maxLength={80}
            />
            <TextField
              id="auto-triggers"
              label="Other ways you say it"
              aria-label="Trigger phrases"
              value={triggers}
              onChange={setTriggers}
              hint="Put a comma between them. You can leave this empty."
              maxLength={200}
            />
            {template && (
              <Note>
                It also answers <Q>{skillName(template)}</Q>
              </Note>
            )}
          </>
        ) : (
          <Voice>
            You asked for <Q>{defaultPlaybookName(trace)}</Q>.{" "}
            {whole.length ? whole.join(" ") : "I couldn’t find the marked steps again by myself."}
          </Voice>
        )}
        <Problem>{error}</Problem>
        <InApp>{trace.appLabel}</InApp>
        <Lines lines={compiled.steps} problems={compiled.problems} />
      </Sheet>
      {sure && (
        <SureSheet
          title="Forget this task?"
          go="Forget it"
          onGo={forget}
          onClose={() => setSure(false)}
        >
          What you asked for and the {compiled.steps.length} steps go for good. Nothing changes in{" "}
          {trace.appLabel}.
        </SureSheet>
      )}
    </>
  );
}
