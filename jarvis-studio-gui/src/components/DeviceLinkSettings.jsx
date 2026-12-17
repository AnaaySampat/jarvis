/* The switch for phone and PC as one (brain/remote/deviceLink.ts, MASTERPLAN idea 12,
 * devices-v1): off until turned on. Beside "Let JARVIS use my PC's read-only tools". While
 * off, nothing moves between the phone and the PC in either direction; the PC's presence
 * still shows. */

import { useSyncExternalStore } from "react";
import { Field, More, Toggle } from "./Sheet";

function DeviceLinkGroup({ deviceLink }) {
  const snap = useSyncExternalStore(deviceLink.subscribe, deviceLink.snapshot);
  const hint = snap.on
    ? "On. Ask JARVIS to continue something on your PC, send it a file, or bring one of its recent files here. Each time, JARVIS asks you on this phone first. What your PC sends shows as a notification you tap; files go to Download/JARVIS."
    : "Off. When on, links, text and files can move between this phone and your PC, each one only after you say yes on the phone. Apps, installers and scripts are never taken.";
  return (
    <>
      <Toggle
        label="Let my phone and PC work together"
        checked={snap.on}
        onChange={(on) => void deviceLink.setOn(on)}
        hint={hint}
      />
      {snap.pc && (
        <Field label="Your PC">
          <span className="sp-desc">
            {snap.pc.name ? `“${snap.pc.name}”: ` : ""}
            {snap.pc.words}
          </span>
        </Field>
      )}
      {snap.busy && (
        <div className="sp-field">
          <span className="sp-desc">{snap.busy}…</span>
        </div>
      )}
      <div className="sp-field">
        <More label="What moves, and how">
          Everything rides the link you paired, signed both ways. A link your PC hands over is never
          opened by itself: it waits as a notification until you tap it. Files move by an id the
          sender made, never by a folder path, at most 50 MB, checked against their SHA-256 before
          they are kept; apps, installers, scripts and disk images are refused either way. Turning
          this off stops anything moving at once.
        </More>
      </div>
    </>
  );
}

export default function DeviceLinkSettings({ deviceLink, pcState }) {
  if (!deviceLink || !pcState || pcState === "idle") return null;
  return <DeviceLinkGroup deviceLink={deviceLink} />;
}
