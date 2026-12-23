/* Learned.jsx — Memory ▸ What I've learned: what the user's words turned out to mean, what went
   wrong often enough to learn from, and what they usually answer. JARVIS found these out by
   itself, so each can be forgotten. */
import { useState } from "react";
import { Head, Note, Q, Row, Value, Voice } from "../../components/page";
import { setLesson } from "../../brain/proof";
import { dayWords } from "../dates";
import { ForgetSheet } from "./Told";

const times = (n) => (n === 1 ? "once" : `${n} times`);
/** A name is kept in small letters ("sam"). */
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What a row of the approval record says: "Yes, 14 in a row", "Yes to 31 of 33", "No, 3 times". */
function answered(a) {
  const all = a.yes + a.no;
  if (!a.yes) return a.no === 1 ? "No, once" : `No, ${a.no} times`;
  if (!a.no) return a.yes === 1 ? "Yes, once" : `Yes, ${a.yes} in a row`;
  return a.streak >= 2 ? `Yes, ${a.streak} in a row` : `Yes to ${a.yes} of ${all}`;
}

const saidSoFar = (a) =>
  `You said ${[a.yes && `yes ${times(a.yes)}`, a.no && `no ${times(a.no)}`].filter(Boolean).join(" and ")}.`;

const model = (route) => route.slice(route.indexOf("/") + 1);
const wentWrong = (l) =>
  `It went wrong ${times(l.because)}${l.model ? ` with ${model(l.model)}` : ""}.`;

export default function Learned({ memory, onForget, onChanged, searching }) {
  const [picked, setPicked] = useState(null); // {kind, id, title, note}
  const { phrasings = [], choices = [], lessons = [], approvals = [], now } = memory ?? {};
  const pick = (kind, id, title, ...note) => setPicked({ kind, id, title, note });
  const seen = (ts) => (ts ? `Last: ${dayWords(ts, now).toLowerCase()}.` : "");

  if (!phrasings.length && !choices.length && !lessons.length && !approvals.length) {
    if (searching) return null;
    return (
      <>
        <Voice>Nothing yet. I learn from how you talk to me and what you answer.</Voice>
        <div className="pg-g3">
          <Note>
            Your own way of asking for something, which Sam you mean, and what you usually say yes
            to all show up here. If something is wrong, you can have me forget it.
          </Note>
        </div>
      </>
    );
  }
  return (
    <>
      {(phrasings.length > 0 || choices.length > 0) && <Head>What your words mean</Head>}
      {phrasings.map((p) => (
        <Row
          key={p.id}
          title={
            <>
              <Q>{cap(p.said)}</Q> means {p.does}
            </>
          }
          sub={p.learned ? "" : "Once more and I do it without asking the AI model"}
          onClick={() =>
            pick(
              "phrasing",
              p.id,
              `“${cap(p.said)}” means ${p.does}`,
              p.learned
                ? "The AI model answered it this way twice, so now I do it at once."
                : "The AI model has answered it this way once.",
              "If it’s wrong, I’ll forget it and ask the model next time.",
            )
          }
        />
      ))}
      {choices.map((c) => (
        <Row
          key={c.id}
          title={
            <>
              <Q>{cap(c.said)}</Q> means {c.name}
            </>
          }
          sub="I still show you who before I send"
          onClick={() =>
            pick(
              "contactChoice",
              c.id,
              `“${cap(c.said)}” means ${c.name}`,
              "Several people have that name and you picked this one, so I offer them first.",
              "If it’s wrong, I’ll forget it and ask which one you mean.",
            )
          }
        />
      ))}

      {lessons.length > 0 && <Head>From tasks that went wrong</Head>}
      {lessons.map((l) => (
        <Lesson
          key={l.id}
          lesson={l}
          onChanged={onChanged}
          onOpen={() =>
            pick(
              "lesson",
              l.id,
              `${l.where}: ${l.line}`,
              wentWrong(l),
              "I only keep it in mind while it’s on.",
            )
          }
        />
      ))}

      {approvals.length > 0 && <Head>What you usually say</Head>}
      {approvals.map((a) => (
        <Value
          key={a.id}
          name={a.label}
          value={answered(a)}
          onClick={() =>
            pick(
              "approval",
              a.id,
              a.label,
              `${saidSoFar(a)} ${seen(a.ts)}`,
              "It’s only a count: I still ask every time. Forgetting it starts the count again.",
            )
          }
        />
      ))}
      {approvals.length > 0 && <Note>I still ask every time.</Note>}

      {picked && (
        <ForgetSheet
          title={picked.title}
          note={picked.note}
          onForget={() => onForget(picked.kind, picked.id)}
          onClose={() => setPicked(null)}
        />
      )}
    </>
  );
}

/** Two things to press: the words open it, the switch makes it count. Nothing reads a lesson
 *  that isn't on. */
function Lesson({ lesson: l, onOpen, onChanged }) {
  const [failed, setFailed] = useState(false);
  const on = l.state === "on";
  const toggle = () => {
    const saved = setLesson(l.id, on ? "off" : "on");
    setFailed(!saved);
    if (saved) onChanged?.();
  };
  return (
    <div className="pg-row">
      <button type="button" className="pg-row__text" onClick={onOpen}>
        <span>
          {l.where}: {l.line}
        </span>
        <small className={failed ? "is-bad" : undefined} role={failed ? "alert" : undefined}>
          {failed
            ? "That didn’t change. Try again."
            : `${wentWrong(l)}${on ? "" : " Off until you turn it on."}`}
        </small>
      </button>
      <button
        type="button"
        className="mem-turn"
        role="switch"
        aria-checked={on}
        aria-label={`Keep in mind: ${l.line}`}
        onClick={toggle}
      >
        <span className="pg-switch" aria-hidden="true" />
      </button>
    </div>
  );
}
