// WhatWorks.jsx — the desktop's Tasks ▸ "What works here": how each app and tool has done on this phone
// (brain/proof.ts). The counts and their words are the core's (`proof.scorecard`).
import { useEffect, useState } from "react";
import { scorecard, subscribeProof } from "../brain/proof";
import { toolActivity } from "../brain/toolActivity";

/** An action that ran and couldn't be checked didn't fail, so its row says which it was. */
const unchecked = (n) => (n ? ` ${n} couldn't be checked.` : "");

export default function WhatWorks() {
  const [card, setCard] = useState(() => scorecard());
  useEffect(() => subscribeProof(() => setCard(scorecard())), []);
  if (!card?.rows.length) return null;
  return (
    <details className="activity-notice">
      <summary>
        What works here · {card.verified}/{card.tried} verified
      </summary>
      {card.rows.map((row) => (
        <p key={`${row.app}|${row.action}`}>
          <strong>{row.app || toolActivity(row.action).title}</strong>: {row.line}
          {unchecked(row.unconfirmed)}
        </p>
      ))}
      <p>
        Counted on this phone only, from what each action&apos;s own result said, over the last 90
        days.
      </p>
    </details>
  );
}
