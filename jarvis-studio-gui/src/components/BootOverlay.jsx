/* BootOverlay.jsx — the boot screen: a systems check that reports only what startup
   has actually done. index.html draws its ring before the bundle loads; this takes over
   in the same place, adds Blip powering on in the middle and one row per real milestone
   (the Rust core, the interface, the keys or the backend, the assistant). It never holds
   the app back: when the last milestone lands it shows the finished check for a moment
   and fades while the home screen is already live underneath. Startup that stalls still
   gets the recovery buttons, and after 40 s the "needs attention" text. */
import { useEffect, useMemo, useState } from "react";
import { coreReady } from "../brain/core";
import { bootTimes } from "../boot/bootTimes";
import Blip from "../pet/Blip";
import { petEnabled, petIdentity, petSeed } from "../pet/pet";
import "./setup-progress.css";
import "./boot.css";

const HELP_AFTER_S = 8;
const ATTENTION_AFTER_S = 40;
// The finished check stays up this long, then fades for FADE_MS.
const SETTLE_MS = 280;
const FADE_MS = 380;

const still = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** This install's Blip, unless it's switched off or the core never loaded. */
function useBootPet() {
  return useMemo(() => {
    try {
      return coreReady() && petEnabled() ? petIdentity(petSeed()) : null;
    } catch {
      return null;
    }
  }, []);
}

/** The systems check: one row per milestone, each only "done" once it happened. */
function bootRows({ localAssistant, mounted, linked, configured, connected }) {
  const core = coreReady();
  const rows = [
    {
      id: "core",
      name: "Core",
      done: core,
      failed: !core,
      doneText: "Online",
      detail: core && bootTimes.coreMs != null ? `${bootTimes.coreMs} ms` : "",
    },
    { id: "ui", name: "Interface", done: mounted, doneText: "Ready" },
  ];
  if (localAssistant) {
    rows.push(
      {
        id: "keys",
        name: "Secure keys",
        done: configured,
        doneText: "Unlocked",
        workText: "Unlocking",
      },
      { id: "brain", name: "Assistant", done: connected && configured, doneText: "Online" },
    );
  } else {
    rows.push(
      {
        id: "link",
        name: "Backend link",
        done: linked,
        doneText: "Linked",
        workText: "Connecting",
      },
      { id: "config", name: "Configuration", done: configured, doneText: "Loaded" },
    );
  }
  let current = false;
  return rows.map((row) => {
    let state = row.failed ? "fail" : row.done ? "done" : "wait";
    if (state === "wait" && !current) {
      state = "work";
      current = true;
    }
    return { ...row, state };
  });
}

const STATE_TEXT = { wait: "Standby", work: "Checking", fail: "Failed" };

function BootRing({ pet, mood }) {
  return (
    <div className="boot-ring">
      <svg viewBox="0 0 168 168" aria-hidden="true">
        <circle className="r-base" cx="84" cy="84" r="70" />
        <circle className="r-ticks" cx="84" cy="84" r="62" />
        <circle className="r-arc" cx="84" cy="84" r="70" />
        <circle className="r-arc2" cx="84" cy="84" r="48" />
        {!pet && <circle className="r-core" cx="84" cy="84" r="5" />}
      </svg>
      {pet && <Blip identity={pet} mood={mood} size={70} className="boot-pet" />}
    </div>
  );
}

export default function BootOverlay({
  connected,
  onContinue,
  localAssistant = false,
  // Startup facts from App: the backend socket is up / the settings have loaded.
  linked = connected,
  configured = connected,
}) {
  const [secs, setSecs] = useState(0);
  const [mounted, setMounted] = useState(false);
  // Shown at all? A launch that is ready on the first frame never sees the overlay.
  const [shown, setShown] = useState(!connected);
  const [leaving, setLeaving] = useState(false);
  // The desktop backend can drop later on: the check comes back for the reconnect.
  const [wasConnected, setWasConnected] = useState(connected);
  if (connected !== wasConnected) {
    setWasConnected(connected);
    if (!connected) {
      setShown(true);
      setLeaving(false);
    }
  }
  const pet = useBootPet();
  const native = Boolean(window.__TAURI_INTERNALS__);

  useEffect(() => {
    const timer = setTimeout(() => setMounted(true), 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (connected) return undefined;
    const start = Date.now();
    const timer = setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [connected]);

  // Ready: show the finished check briefly, fade, then go. Leaving through "Continue
  // with local features" (connected without the assistant) skips the flourish.
  const complete = Boolean(connected && configured && mounted);
  useEffect(() => {
    if (!connected || !shown) return undefined;
    const hold = complete && !still() ? SETTLE_MS : 0;
    const fade = still() ? 0 : FADE_MS;
    const leave = setTimeout(() => setLeaving(true), hold);
    const gone = setTimeout(() => setShown(false), hold + fade);
    return () => {
      clearTimeout(leave);
      clearTimeout(gone);
    };
  }, [connected, complete, shown]);

  if (!shown) return null;
  const rows = bootRows({ localAssistant, mounted, linked, configured, connected });
  const attention = !connected && secs >= ATTENTION_AFTER_S;
  const help = !connected && secs >= HELP_AFTER_S;
  const coreDown = rows[0].state === "fail";
  const mood = complete ? "proud" : attention || coreDown ? "concerned" : "booting";

  return (
    <div
      className={`boot boot--live${leaving ? " is-leaving" : ""}${complete ? " is-complete" : ""}`}
      role="dialog"
      aria-modal={!leaving}
      aria-labelledby="boot-title"
    >
      <BootRing pet={pet} mood={mood} />
      <div className="boot-head">
        <h1 id="boot-title" className="boot-title">
          JARVIS
        </h1>
        <p className="boot-kicker" role="status">
          {complete ? "All systems online" : attention ? "Connection needs attention" : "Starting"}
        </p>
      </div>
      <ol className="boot-list" aria-label="Startup checks">
        {rows.map((row, i) => (
          <li key={row.id} className={`boot-row is-${row.state}`} style={{ "--i": i }}>
            <span className="boot-row-mark" aria-hidden="true" />
            <span className="boot-row-name">{row.name}</span>
            <span className="boot-row-fill" aria-hidden="true" />
            <span className="boot-row-state">
              {row.state === "done"
                ? row.doneText
                : row.state === "work"
                  ? row.workText || STATE_TEXT.work
                  : STATE_TEXT[row.state]}
              {row.state === "done" && row.detail ? (
                <span className="boot-row-detail"> · {row.detail}</span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
      {(help || attention) && (
        <div className="boot-help">
          <p className="boot-sub">
            {!attention
              ? "Still starting…"
              : localAssistant
                ? "The local assistant could not finish startup. Retry or use reading and steps."
                : "The desktop backend has not connected. You can retry or use local activities."}
          </p>
          <div className="boot-actions">
            <button type="button" className="setup-retry" onClick={onContinue}>
              Continue with local features
            </button>
            <button type="button" className="setup-retry" onClick={() => window.location.reload()}>
              Retry startup
            </button>
          </div>
          <details className="setup-foot">
            <summary>Connection help</summary>
            <p>
              {localAssistant
                ? "The assistant runs in this app. Retry startup if local configuration could not load; you can still use reading and steps."
                : native
                  ? "Restart JARVIS if the backend is unavailable. Backend diagnostics are in the app's backend.log."
                  : "This desktop preview needs its backend running on this computer. Reading and steps work without it. The Android preview runs its assistant in the browser."}
            </p>
          </details>
        </div>
      )}
    </div>
  );
}
