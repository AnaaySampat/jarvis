// SaveCase.jsx — Tasks ▸ "Save as a test case" on a failed task: shows what would leave the
// phone (brain/testCase.ts, everything private already out), then Share.
import { useState } from "react";
import { artifactAction } from "../brain/platform";
import { canSaveCase, testCase } from "../brain/testCase";

const KINDS = [
  ["names", "names"],
  ["numbers", "numbers"],
  ["links", "links"],
  ["words", "your words and JARVIS's"],
];

/** "names (2), links (1)": what was taken out, and in how many places. */
function takenOut(removed) {
  return KINDS.filter(([key]) => removed[key] > 0)
    .map(([key, words]) => `${words} (${removed[key]})`)
    .join(", ");
}

export default function SaveCase({ id }) {
  const [saved, setSaved] = useState(null);
  const [note, setNote] = useState("");
  if (!canSaveCase(id)) return null;
  if (!saved)
    return (
      <button
        className="activity-clear"
        onClick={() =>
          setSaved(testCase(id) || { ok: false, why: "This task can't be made into a test case." })
        }
      >
        Save as a test case
      </button>
    );
  const file = saved.ok ? JSON.stringify(saved.case, null, 2) : "";
  const share = async () => {
    setNote("");
    const r = await artifactAction("share", "jarvis-test-case.json", file);
    if (!r.ok) setNote(r.summary || "That didn't work.");
  };
  const out = saved.ok ? takenOut(saved.removed) : "";
  return (
    <div className="activity-notice">
      <strong>Test case</strong>
      {saved.ok ? (
        <>
          <p>
            This is all that would be shared: which tools ran, in what order and how each ended. It
            goes nowhere until you tap Share.
          </p>
          {out && <p>Taken out: {out}.</p>}
          <div className="activity-proof-details activity-case">
            <code>{file}</code>
          </div>
          <button className="activity-clear" onClick={share}>
            Share
          </button>{" "}
        </>
      ) : (
        <p>{saved.why}</p>
      )}
      <button
        className="activity-clear"
        onClick={() => {
          setSaved(null);
          setNote("");
        }}
      >
        Close
      </button>
      {note && <p role="status">{note}</p>}
    </div>
  );
}
