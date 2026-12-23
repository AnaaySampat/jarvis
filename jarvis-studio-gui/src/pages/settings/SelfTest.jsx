/* SelfTest.jsx — JARVIS tests itself: now, on a button (brain/selfTest.ts changes nothing on the
   phone), and at night while it charges (SelfTestNight.kt steps the media volume once and puts
   it back). At night it can also look at what failed (LessonsNight.kt). What a test found leaves
   the phone only through Share. */
import { useEffect, useState } from "react";
import { Head, Note, Steps, Switch, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { artifactAction } from "../../brain/platform";
import { lessonsSwitch } from "../../brain/lessonsNight";
import { nightlySelfTest } from "../../brain/selfTest";
import { Needs, Why } from "./parts";
import { counts, curly, nightWords } from "./wording";

const share = (name, data) => artifactAction("share", name, JSON.stringify(data, null, 2));

const STATE = { passed: "done", failed: "failed", skipped: "skipped" };
const Results = ({ results }) => (
  <Steps
    steps={results.map((c) => ({
      text: c.title,
      sub: curly(c.status === "skipped" ? `Skipped. ${c.detail}` : c.detail),
      state: STATE[c.status],
    }))}
  />
);

/** A switch the phone keeps itself. undefined: not answered yet; null: it couldn't be read. */
function useNightSwitch(ask) {
  const [state, setState] = useState(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void ask("get").then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [ask]);
  const set = async (on) => {
    setBusy(true);
    const next = await ask(on ? "on" : "off");
    if (next !== null) setState(next);
    setBusy(false);
  };
  return [state, busy, set];
}

export default function SelfTestPage({ open, onClose, sysInfo, pcState, onSelfTest }) {
  const [running, setRunning] = useState(false);
  const [file, setFile] = useState(null);
  const [problem, setProblem] = useState("");
  const [now] = useState(() => Date.now());
  const [night, nightBusy, setNight] = useNightSwitch(nightlySelfTest);
  const [learn, learnBusy, setLearn] = useNightSwitch(lessonsSwitch);
  const run = async () => {
    setRunning(true);
    setProblem("");
    try {
      setFile(await onSelfTest({ sysInfo, pcState: pcState || "" }));
    } catch (err) {
      setProblem(`The test couldn’t run: ${err?.message || err}`);
    } finally {
      setRunning(false);
    }
  };
  const t = file?.self_test;
  const last = night?.nights?.[0];
  const kept = last?.self_test;
  return (
    <Sheet
      open={open}
      title="Self-test"
      onClose={onClose}
      action={
        onSelfTest && {
          label: running ? "Testing…" : t ? "Test again" : "Test me now",
          disabled: running,
          onClick: () => void run(),
        }
      }
      actions={
        <>
          {t && (
            <button
              type="button"
              className="pg-tool"
              onClick={() => void share("jarvis-self-test.json", file)}
            >
              Share
            </button>
          )}
          <Why title="What I test">
            <p>
              Now: my core, storage, the link to Android, permissions, “Hey Jarvis”, your keys, one
              tool (the time) and the link to your PC. None of it changes anything on the phone.
            </p>
            <p>
              At night: the same permissions, wake word and keys, with this app closed and nothing
              you’d see or hear. I step the media volume once, when nothing is playing, and put it
              back. The torch, a timer, the TV, the PC and playbooks are skipped, and I say why. No
              model is asked.
            </p>
            <p>
              Learning from what failed: one request a night to your model, and only when something
              failed twice in the same place. It gets the app’s name, the tool, the model and a
              short code for what went wrong. Never what you asked, what was on the screen, a
              message or a contact.
            </p>
          </Why>
        </>
      }
    >
      {t ? (
        <div role="status">
          <h2 className="pg-title">{t.failed ? counts(t) : `Everything I ran passed`}</h2>
          {!t.failed && t.skipped > 0 && <Note>{counts(t)}</Note>}
          <div className="pg-g5">
            <Results results={t.results} />
          </div>
        </div>
      ) : (
        <Voice>Ten checks on myself. They need nothing from you and change nothing.</Voice>
      )}
      <Needs>{problem}</Needs>

      <Head>While you sleep</Head>
      {night === null && (
        <Needs>Your phone didn’t tell me about the night test. Open this again.</Needs>
      )}
      {night && (
        <Switch
          title="Test myself at night"
          sub={
            night.enabled
              ? "Between 1 and 5, while the phone charges. You hear of it only if something failed."
              : "Between 1 and 5, while the phone charges unused"
          }
          on={night.enabled}
          disabled={nightBusy}
          onChange={(on) => void setNight(on)}
        />
      )}
      {learn === null && (
        <Needs>Your phone didn’t tell me whether I learn from what failed. Open this again.</Needs>
      )}
      {typeof learn === "boolean" && (
        <Switch
          title="Learn from what failed"
          sub="Your model looks at it once a night and may suggest a lesson. It does nothing until you turn it on in Memory."
          on={learn}
          disabled={learnBusy}
          onChange={(on) => void setLearn(on)}
        />
      )}
      {kept && (
        <>
          <Head>{`${nightWords(kept.night, now)}: ${counts(kept)}`}</Head>
          <Results results={kept.results} />
          <button
            type="button"
            className="pg-link"
            onClick={() => void share(`jarvis-self-test-${kept.night || "night"}.json`, last)}
          >
            Share that night
          </button>
        </>
      )}
    </Sheet>
  );
}
