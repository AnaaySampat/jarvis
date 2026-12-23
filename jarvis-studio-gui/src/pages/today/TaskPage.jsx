/* TaskPage.jsx — one task: what was asked, how it ended, its steps on a thread, the screens it
   was checked against, and what can still be done about it. "Done" is only ever the task's own
   state; "checked" only its verified receipt. */
import { useState } from "react";
import { Head, Note, Row, Steps, Value, Voice } from "../../components/page";
import Sheet, { HeaderButton } from "../../components/Sheet";
import { artifactAction } from "../../brain/platform";
import { canSaveCase, testCase } from "../../brain/testCase";
import { takenOut } from "../../components/testCaseWords";
import { clockAt, dayWords } from "../dates";
import Said from "../Said";
import { howLong, linesOf, planLines, STATE_WORDS, stepsOf, summaryOf } from "./tasks";

/** How it stands, in a sentence. The time only once it is over, and only when it is known. */
function howItWent(p, now) {
  if (p.active) return "";
  const day = dayWords(p.at, now);
  const when = !p.at
    ? ""
    : day === "Today"
      ? ` at ${clockAt(p.at)}`
      : ` ${day === "Yesterday" ? "yesterday" : `on ${day}`} at ${clockAt(p.at)}`;
  const took = p.ms ? `, in ${howLong(p.ms)}` : "";
  switch (p.state) {
    case "completed":
      return `Done${when}${took}.${p.verified ? " I checked the result." : ""}`;
    case "partial":
      return `I finished part of it${when}.`;
    case "failed":
      return `I didn’t finish. I stopped${when}.`;
    case "cancelled":
      return `Stopped${when}.`;
    default:
      return `This is waiting for you${p.at ? `, since${when.replace(/^ at/, "")}` : ""}.`;
  }
}

const printable = (value) => {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2).slice(0, 4000);
  } catch {
    return String(value ?? "");
  }
};
const expiry = (value) => {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? String(value) : at.toLocaleString();
};
const Lines = ({ title, lines }) =>
  lines.length > 0 && (
    <>
      <Head>{title}</Head>
      <ul className="td-list">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </>
  );

/** What waits for an OK that is given somewhere else (the PC's own screen). */
function Approval({ approval }) {
  return (
    <>
      <Head>Waiting for an OK</Head>
      {approval.action && <Value name="To do" value={approval.action} />}
      {approval.target && <Value name="Where" value={approval.target} />}
      {approval.consequence && <Value name="What it changes" value={approval.consequence} />}
      {approval.risk && <Value name="Risk" value={approval.risk} />}
      {approval.expiresAt && <Value name="Until" value={expiry(approval.expiresAt)} />}
      <Note>This only shows it. The OK for exactly this is given on the PC.</Note>
    </>
  );
}

function TestCase({ id, onClose }) {
  const [saved] = useState(
    () => testCase(id) || { ok: false, why: "This task can’t be made into a test case." },
  );
  const [said, setSaid] = useState(null);
  const file = saved.ok ? JSON.stringify(saved.case, null, 2) : "";
  const out = saved.ok ? takenOut(saved.removed) : "";
  const share = async () => {
    setSaid(null);
    const r = await artifactAction("share", "jarvis-test-case.json", file);
    if (!r.ok) setSaid({ text: r.summary || "That didn’t work.", bad: true });
  };
  return (
    <Sheet
      open
      title="Save as a test case"
      onClose={onClose}
      action={saved.ok ? { label: "Share", onClick: share } : undefined}
    >
      {saved.ok ? (
        <>
          <Voice>
            This is all that would be shared: which tools ran, in what order and how each ended. It
            goes nowhere until you press Share.
          </Voice>
          {out && <Note>{`Taken out: ${out}.`}</Note>}
          <Said said={said} />
          <code className="td-code">{file}</code>
        </>
      ) : (
        <Voice>{saved.why}</Voice>
      )}
    </Sheet>
  );
}

function Task({ piece: p, now, taskActions, nav, onClose }) {
  const { main } = p;
  const [over, setOver] = useState(null); // "more" | "proof" | "raw" | "case" | an image
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const checkable = p.tasks.find((t) => t.canCheck);
  const shots = p.tasks.flatMap((t) => t.items ?? []).filter((i) => i.kind === "shot");
  const raw = p.tasks.flatMap((t) => t.items ?? []).filter((i) => i.kind === "step");
  const proofs = p.tasks.filter((t) => t.proof);
  const steps = stepsOf(p);
  const shown = steps.map((s) => s.text);
  const summary = p.active ? "" : summaryOf(p);
  const plan = planLines(main.plan);
  const caseId = p.tasks.find((t) => t.workflowId)?.workflowId;
  const canSave = ["failed", "partial"].includes(p.state) && canSaveCase(caseId);
  const facts = {
    where:
      main.deviceLabel ||
      (main.kind === "phone" || main.source === "phone" ? "This phone" : "Your PC"),
    risk: main.risk,
  };

  const recover = async (resume) => {
    if (busy) return;
    setBusy(true);
    try {
      setReport(
        resume
          ? { reason: await taskActions.onResumeWorkflow(checkable, report.token) }
          : await taskActions.onCheckWorkflow(checkable),
      );
    } catch (error) {
      setReport({ reason: error?.message || String(error) });
    } finally {
      setBusy(false);
    }
  };

  // Nothing happened yet, so asking again can't do anything twice.
  const again =
    p.said &&
    p.state === "failed" &&
    !linesOf(p, "completed").length &&
    !linesOf(p, "uncertain").length;
  let action;
  if (p.active)
    action = {
      label: "Stop",
      careful: true,
      disabled: p.tasks.some((t) => t.status === "cancelling"),
      onClick: () => p.tasks.forEach((t) => taskActions.onStopTask(t.id)),
    };
  else if (checkable && report?.canResume)
    action = { label: "Do the rest", go: true, disabled: busy, onClick: () => recover(true) };
  else if (again) action = { label: "Ask me again", onClick: () => nav.say(p.goal) };
  else if (checkable && !report)
    action = {
      label: busy ? "Checking" : "Check what happened",
      disabled: busy,
      onClick: () => recover(false),
    };

  return (
    <>
      <Sheet
        open
        title={STATE_WORDS[p.state]}
        onClose={onClose}
        action={action}
        actions={<HeaderButton icon="more" label="More" onClick={() => setOver("more")} />}
      >
        <p className={`pg-title${p.said ? " pg-q" : ""}`}>{p.goal}</p>
        <Voice>
          {p.active
            ? steps.at(-1)?.state === "now"
              ? "I’m at it now."
              : "I’m working on it."
            : [howItWent(p, now), summary].filter(Boolean).join(" ")}
        </Voice>
        {report && (
          <p className="pg-note pg-said" role="status">
            {report.reason}
          </p>
        )}
        {p.tasks.map((t) =>
          t.waitingReason ? <Note key={t.id}>{`Waiting: ${t.waitingReason}`}</Note> : null,
        )}
        {main.approval && <Approval approval={main.approval} />}
        <div className="pg-g5" />
        {steps.length > 0 && <Steps steps={steps} />}
        {shots.length > 0 && (
          <div className="td-shots" data-wide>
            {shots.map((shot, i) => (
              <button
                key={shot.receiptKey || i}
                type="button"
                aria-label={`What the screen showed, ${i + 1} of ${shots.length}`}
                onClick={() => setOver(shot.image)}
              >
                <img src={shot.image} alt="" loading="lazy" />
              </button>
            ))}
          </div>
        )}
        <Lines
          title="Finished"
          lines={linesOf(p, "completed", [...shown, ...raw.map((r) => r.line)])}
        />
        <Lines title="I’m not sure about" lines={linesOf(p, "uncertain")} />
        <Lines
          title="Not done"
          lines={
            p.state === "completed"
              ? []
              : linesOf(
                  p,
                  "remaining",
                  raw.map((r) => r.line),
                )
          }
        />
        {!plan.length && main.outline?.length > 0 && (
          <>
            <Head>What I planned</Head>
            <Steps steps={main.outline.map((text) => ({ text }))} />
          </>
        )}
        {p.tasks.map((t) =>
          t.retryInfo ? <Note key={t.id}>{`Trying again: ${t.retryInfo}`}</Note> : null,
        )}
        {["needs_you", "partial"].includes(p.state) &&
          p.tasks.map((t) =>
            t.recoveryInfo ? (
              <Note key={t.id}>
                {t.source === "workflow"
                  ? "I never do a step again by myself. Check first, then I can do the rest."
                  : t.recoveryInfo}
              </Note>
            ) : null,
          )}
        {again && checkable && !report && (
          <Row
            title="Check what happened"
            sub="I look again at what I started, and change nothing"
            onClick={() => recover(false)}
          />
        )}
        {["needs_you", "partial"].includes(p.state) && (
          <Row
            title="Open the chat"
            sub="What I saved so far is in it"
            onClick={() => {
              onClose();
              nav.conversation();
            }}
          />
        )}
      </Sheet>
      <Sheet open={over === "more"} low title="This task" onClose={() => setOver(null)}>
        {proofs.length > 0 && (
          <Row
            title={p.verified ? "Proof it worked" : "What I have to show for it"}
            sub={p.verified ? "I checked it against the screen" : "Not checked against the screen"}
            onClick={() => setOver("proof")}
          />
        )}
        {raw.length > 0 && (
          <Row
            title="Every step as I noted it"
            sub="With my looks at the screen, and how long each took"
            onClick={() => setOver("raw")}
          />
        )}
        {canSave && (
          <Row
            title="Save as a test case"
            sub="Everything private is taken out first"
            onClick={() => setOver("case")}
          />
        )}
        <Value name="Where" value={facts.where} />
        {facts.risk && <Value name="Risk" value={facts.risk} />}
      </Sheet>
      <Sheet
        open={over === "proof"}
        title={p.verified ? "Proof it worked" : "What I have to show for it"}
        onClose={() => setOver(null)}
      >
        <Voice>
          {p.verified
            ? "The phone checked the result against the screen. This is its receipt."
            : "This is what came back. Nothing here was checked against the screen."}
        </Voice>
        {proofs.map((t) => (
          <code key={t.id} className="td-code">
            {printable(t.proof)}
          </code>
        ))}
      </Sheet>
      <Sheet open={over === "raw"} title="Every step" onClose={() => setOver(null)}>
        <ol className="td-raw">
          {raw.map((s, i) => (
            <li key={s.receiptKey || i} className={s.ok === false ? "is-bad" : undefined}>
              {s.line}
            </li>
          ))}
        </ol>
      </Sheet>
      {over === "case" && <TestCase id={caseId} onClose={() => setOver(null)} />}
      <Sheet
        open={String(over).startsWith("data:") || String(over).startsWith("blob:")}
        title="What the screen showed"
        onClose={() => setOver(null)}
      >
        <img className="td-shot" src={over} alt="The screen at that moment" />
      </Sheet>
    </>
  );
}

export default function TaskPage({ piece, ...rest }) {
  return piece ? <Task piece={piece} {...rest} /> : null;
}
