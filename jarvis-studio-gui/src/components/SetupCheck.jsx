/* "Check my setup": one tap, every finding with its fix (brain/setupCheck.ts). Each fix
 * runs the same thing Settings' own buttons do; after one, the check runs again so the
 * list shows what's really fixed, not what was tapped. */

import { useCallback, useEffect, useRef, useState } from "react";
import { androidPlatform, homeNetwork, requestNotificationAccess } from "../brain/platform";
import { checkSetup } from "../brain/setupCheck";
import { Group } from "./Sheet";
import Icon from "./Icon";

const LAMP = { fix: "sp-lamp--warn", unknown: "", ok: "sp-lamp--on" };
const WORD = { fix: "Needs you", unknown: "Not checked", ok: "OK" };

export default function SetupCheck({ sysInfo, pcState, onNavigate, onPair, onTest }) {
  const [report, setReport] = useState(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");

  const lastRun = useRef(0);
  const run = useCallback(async () => {
    const mine = ++lastRun.current;
    setRunning(true);
    try {
      const found = await checkSetup({
        sysInfo,
        pcState: pcState || "",
        online: typeof navigator === "undefined" || navigator.onLine !== false,
      });
      if (mine === lastRun.current) setReport(found);
    } finally {
      if (mine === lastRun.current) setRunning(false);
    }
  }, [sysInfo, pcState]);

  // A list on screen is about now: Android's settings change while JARVIS is behind them,
  // and Wi-Fi takes a few seconds to come back after that.
  const listed = Boolean(report);
  useEffect(() => {
    if (!listed) return undefined;
    const again = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    window.addEventListener("offline", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
      window.removeEventListener("offline", again);
    };
  }, [listed, run]);

  const fix = async (action) => {
    setNote("");
    let result;
    if (action === "keys") return onNavigate("keys");
    if (action === "voice") return onNavigate("voice");
    if (action === "telegram") return onNavigate("linked");
    if (action === "pair") return onPair?.();
    if (action === "test") return onTest?.();
    if (action === "accessibility") result = await androidPlatform.openAccessibilitySettings();
    else if (action === "notification_access") result = await requestNotificationAccess();
    else if (action === "home_wifi") result = await homeNetwork("mark");
    else result = await androidPlatform.system.control(action);
    if (result?.summary) setNote(result.summary);
    void run(); // what was fixed right here; a settings screen's change shows on the way back
  };

  return (
    <Group title="Check my setup">
      <div className="sp-field sc-head">
        <p className="sp-desc">
          {report
            ? report.summary
            : "One tap checks your AI key, the phone's permissions, background running and everything waiting on them, and offers a fix for each."}
        </p>
        <button
          type="button"
          className={`sp-btn${report?.fixes ? "" : " sp-btn--primary"}`}
          onClick={() => void run()}
          disabled={running}
        >
          {running ? "Checking…" : report ? "Check again" : "Check my setup"}
        </button>
      </div>
      {report?.items.map((it) => (
        <div className={`sp-field sc-item sc-item--${it.status}`} key={it.id}>
          <div className="sp-row">
            <span className="sp-label">
              <Icon
                name={it.status === "ok" ? "check" : it.status === "fix" ? "alert" : "help"}
                size={15}
              />{" "}
              {it.title}
            </span>
            <span className={`sp-lamp ${LAMP[it.status]}`}>{WORD[it.status]}</span>
          </div>
          {it.detail && <p className="sp-desc">{it.detail}</p>}
          {it.fix && (
            <button
              type="button"
              className={`sp-btn${it.status === "fix" ? " sp-btn--primary" : " sp-btn--quiet"}`}
              aria-label={`${it.fix.label}: ${it.title}`}
              onClick={() => void fix(it.fix.action)}
            >
              {it.fix.label}
            </button>
          )}
        </div>
      ))}
      {note && (
        <div className="sp-field">
          <p className="sp-desc" role="status">
            {note}
          </p>
        </div>
      )}
    </Group>
  );
}
