/* HowItGoes.jsx — what has worked on this phone (brain/proof.ts) and how long requests take
   (brain/toolMetrics.ts). Counted from what ran, never estimated. */
import { useEffect, useState } from "react";
import { Head, Note, Row, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { scorecard, subscribeProof } from "../../brain/proof";
import { toolActivity } from "../../brain/toolActivity";
import { toolPerformance } from "../../brain/toolMetrics";

const times = (n) => (n === 1 ? "once" : n === 0 ? "never" : `${n} times`);
const checked = ({ tried, verified }) => {
  if (!verified) return `I tried ${times(tried)}, and couldn’t confirm that it worked.`;
  const all = verified === tried;
  return (
    `I tried ${times(tried)}, and confirmed that it worked ${all ? (tried === 1 ? "" : "every time") : times(verified)}`.trim() +
    "."
  );
};
const seconds = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

function Numbers({ tasks, timings, onClose }) {
  const [card, setCard] = useState(() => scorecard());
  useEffect(() => subscribeProof(() => setCard(scorecard())), []);
  const p = toolPerformance(tasks ?? []);
  const works = card?.rows ?? [];
  return (
    <Sheet open title="How it’s been going" onClose={onClose}>
      {!works.length && !p.tasks && !timings.length && (
        <Voice>Nothing to count yet. Ask me to do something and it shows up here.</Voice>
      )}
      {works.length > 0 && (
        <>
          <Head>What works on this phone</Head>
          <Voice>{checked(card)}</Voice>
          {works.map((row) => (
            <Row
              key={`${row.app}|${row.action}`}
              title={row.app || toolActivity(row.action).title}
              sub={`${row.line}${row.unconfirmed ? ` ${row.unconfirmed} couldn’t be checked.` : ""}`}
            />
          ))}
          <Note>
            Counted on this phone only, from what each action’s own result said, over the last 90
            days.
          </Note>
        </>
      )}
      {p.tasks > 0 && (
        <>
          <Head>{`Where the time went in ${p.tasks === 1 ? "one task" : `${p.tasks} tasks`}`}</Head>
          <Value name="Choosing what to do" value={seconds(p.choosing_ms)} />
          <Value name="Doing it" value={seconds(p.executing_ms)} />
          <Value name="Checking it" value={seconds(p.verifying_ms)} />
          <Value name="Asked a model" value={times(p.requests)} />
          <Value name="Another model answered" value={times(p.fallbacks)} />
          <Value name="Asked two at once" value={times(p.hedges)} />
          <Value name="Actions that didn’t make sense" value={`${p.invalid} of ${p.proposed}`} />
          <Value name="Repeats I stopped" value={p.duplicates} />
          <Value name="Tasks I could check at the end" value={`${p.verified} of ${p.tasks}`} />
          <Note>
            For the tasks on the list now. Things I do at the same time are each counted in full.
          </Note>
        </>
      )}
      {timings.length > 0 && (
        <>
          <Head>Your last requests</Head>
          <ul className="td-raw">
            {[...timings].reverse().map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}

export default function HowItGoes({ open, tasks, timings = [], onClose }) {
  return open ? <Numbers tasks={tasks} timings={timings} onClose={onClose} /> : null;
}
