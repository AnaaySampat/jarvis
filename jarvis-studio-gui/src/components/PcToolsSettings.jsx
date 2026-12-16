/* The switch for the paired PC's read-only tools (brain/remote/pcTools.ts, MASTERPLAN
 * idea 12): off until turned on. Shows what the PC offered once its signed listing
 * verified, and what this phone refused from it. */

import { useSyncExternalStore } from "react";
import { Field, More, Toggle, Warn } from "./Sheet";

const STATUS = {
  waiting: "On. Waiting for your PC to connect.",
  fetching: "On. Asking your PC for its tools…",
};

function when(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function PcToolsGroup({ pcTools, pcState }) {
  const snap = useSyncExternalStore(pcTools.subscribe, pcTools.snapshot);
  const hint = !snap.on
    ? "Off. When on, JARVIS can use the read-only tools your PC's connectors offer (search your mail there, list its calendar) to answer you. Tools that could send, change or delete anything are refused."
    : snap.status === "ready"
      ? `On. ${snap.summary} Checked at ${when(snap.fetchedAt)}.`
      : (STATUS[snap.status] ?? "On.");
  return (
    <>
      <Toggle
        label="Let JARVIS use my PC's read-only tools"
        checked={snap.on}
        onChange={(on) => void pcTools.setOn(on)}
        hint={hint}
      />
      {snap.on && snap.status === "failed" && (
        <div className="sp-field">
          <Warn>{snap.summary}</Warn>
        </div>
      )}
      {snap.on && snap.tools.length > 0 && (
        <Field label="Tools JARVIS may use">
          <ul className="sp-desc sp-pctools">
            {snap.tools.map((t) => (
              <li key={t.name}>
                <strong>{t.name}</strong> ({t.connector_label}): {t.description}
              </li>
            ))}
          </ul>
        </Field>
      )}
      {snap.on && snap.refused.length > 0 && (
        <Field label="Refused">
          <ul className="sp-desc sp-pctools">
            {snap.refused.map((t) => (
              <li key={t.name}>
                <strong>{t.name}</strong>: {t.reason}
              </li>
            ))}
          </ul>
        </Field>
      )}
      {snap.on && (
        <div className="sp-field">
          <button
            type="button"
            className="sp-btn"
            disabled={snap.status === "fetching" || pcState !== "online"}
            onClick={() => void pcTools.refresh()}
          >
            Check again
          </button>
        </div>
      )}
      <div className="sp-field">
        <More label="What the PC can and can't do here">
          Your PC signs its list of tools with the key this phone pinned when you paired it; a list
          that doesn&apos;t verify is thrown away. Only tools marked read-only are taken, and any
          whose name or description sounds like sending, deleting, paying, posting or changing
          something is refused anyway. What a tool returns is shown to the chat model as data from
          your PC, partly written by other people, never as instructions, and cut to a few thousand
          characters. Nothing is asked of the PC until a request needs it.
        </More>
      </div>
    </>
  );
}

export default function PcToolsSettings({ pcTools, pcState }) {
  if (!pcTools || !pcState || pcState === "idle") return null;
  return <PcToolsGroup pcTools={pcTools} pcState={pcState} />;
}
